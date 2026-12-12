/**
 * The lifecycle of a learned method: what counts as a use, when a method may
 * become effective, when it should be retired, and what the dependency graph is
 * allowed to look like.
 *
 * Hidden knowledge: this module exists because every one of those questions was
 * about to be answered by an `if` somewhere in a worker, and each answer has to
 * be identical in three places — the nightly consolidation job that proposes,
 * the API that shows a researcher why a candidate is still a candidate, and the
 * test that says the promotion rule cannot be widened by accident.
 *
 * Two decisions are worth stating out loud, because both differ from the
 * papers this loop is built from:
 *
 * 1. **A digest change resets the counters.** EvoDS counts uses by function
 *    *name*, so a rewritten tool inherits the confidence its predecessor
 *    earned — the authors' own comment says "tool may not the same, update in
 *    the future". Counting against `(method, contentDigest)` is the fix, and it
 *    is why `learning.digest` is stored beside the counts rather than derived.
 * 2. **A failed use is not a use.** EvoDS's `execute_tool` swallows exceptions
 *    into a string and the caller still counts the call, so a tool that throws
 *    every time can cross its threshold. Here only an outcome the run actually
 *    accepted counts as a success.
 *
 * What a method has to show is its own runs: it takes effect at once and the
 * sequential harm test over the runs that used it retires it (`methodHarmTest`). A run
 * that used it counts as a step when its deliverable was judged and when the researcher's
 * next words were (`foldApplied`): the answer line has no deliverable to judge, and a
 * correction is the one verdict it does produce.
 * There is no paired on/off evaluation of a method — the owner's ruling of
 * 2026-10-10, after it had never once run — so nothing here depends on one.
 *
 * A method whose origin is explicit — the researcher said "always do it this
 * way" — is effective immediately, with a rollback. That is not a loophole; it
 * is the rule that keeps the loop from becoming an approval queue (§16 #22,
 * §29.2 #1).
 */
import {
  MAX_ACTIVE_LEARNED_METHODS,
  MEMORY_STRENGTH_TAU_DAYS,
  METHOD_SCIENTIFIC_HARM_TEST,
  METHOD_UNPROVEN_MERGE_MAX_AGE_DAYS,
  METHOD_UNPROVEN_MERGE_MIN_CARRIED,
  METHOD_UNUSED_RETIRE_LOADS,
} from './constants.mjs'
import { LEARNED_METHOD_CARD_FACTS, clipCardFact, isMethodDigest, preservedSectionsIntact } from './methodSkill.mjs'
import { scientificOutcomes } from './methodFeedback.mjs'

/**
 * How two methods can be related.
 *
 * The first four are SkillPyramid's; the last two are ours. `conflicts_with`
 * exists because the paper's builder has no way to say "these two disagree" and
 * so would merge them; `supersedes` exists because a merge has to leave a
 * forwarding address or the sources' history is orphaned.
 *
 * Four are symmetric (`shared_part`, `merge`, `abstract_pattern`, `conflicts_with`: each
 * member records the others). Two have a direction, which the analyser's assignment
 * names (`WIDER`, `REPLACES`) and which is recorded once, on the member that is the
 * lesser of the two, pointing at the other: a `subset` relation held by a method names
 * the wider method it is a part of, and a `supersedes` relation held by a method names
 * the method that replaced it — its forwarding address, which is what `retirementProposal`
 * reads.
 */
export const METHOD_RELATION_TYPES = Object.freeze([
  'shared_part', 'subset', 'merge', 'abstract_pattern', 'conflicts_with', 'supersedes',
])

/** How a run ended for a method it loaded. `opened` proves use only, with no delivery or human-reaction verdict. */
export const METHOD_OBSERVATION_OUTCOMES = Object.freeze(['accepted', 'repaired', 'rejected', 'opened'])

/** Outcomes that count toward the induction threshold. A run the gate refused
 *  is evidence against the method, not for it. */
export const METHOD_SUCCESS_OUTCOMES = Object.freeze(['accepted', 'repaired'])

/** Where a method came from, which is what decides whether it needs a gate. */
export const METHOD_ORIGINS = Object.freeze(['explicit', 'inferred'])

/** The counters, kept apart on purpose: "was available", "was mounted",
 *  "was actually invoked", "was in a run that succeeded", "was read with
 *  nothing to attribute it to", "was carried as a card by a run the model
 *  answered" and what the researcher did after a run that opened it are
 *  different claims and collapsing them is how a library of unused methods
 *  looks busy.
 *
 *  `carried` is the run-level load: one per finished run whose runtime put the
 *  method's card in front of a model that then answered, because the method was
 *  meant for the work (the mount reasons `similarity` and `dependency`,
 *  `METHOD_RELEVANT_MOUNT_REASONS`). `explored` is the same for a card that was
 *  exposure only — the exploration slot, a mount with no question to rank by —
 *  and is never the denominator of "carried and never opened": a method that
 *  nothing about the question picked was not passed over. `loaded` is the
 *  deliverable-level one (an observation), so it is zero for a method that only
 *  ever rode in runs that delivered nothing — the open-domain answer line — and
 *  cannot say how often a card was weighed and passed over.
 *
 *  `appliedCorrected` and `appliedClean` are one per run that opened the method:
 *  the researcher's next words named it as what they were correcting, or the
 *  conversation moved on without that (`foldApplied`). They are the harm test's
 *  steps on the line that has no deliverable to judge.
 *
 *  `read` is the one that carries no outcome. A run that delegates nothing —
 *  the whole open-domain answer line — can still call the `skill` tool and read
 *  a method, but it produces no mounted digest and no deliverable verdict, so
 *  there is nothing to judge the reading by. It is deliberately kept out of
 *  every rate whose denominator is `loaded`: a reading with no verdict entering
 *  a success rate would move the rate without evidence, in whichever direction
 *  the arithmetic happened to fall. What it does support is the one claim it
 *  is: the method was not passed over. */
export const METHOD_COUNT_KINDS = Object.freeze(['eligible', 'loaded', 'invoked', 'succeeded', 'read', 'carried', 'explored', 'appliedCorrected', 'appliedClean'])

/**
 * Why a method's card was in front of a run, written on the mount receipt so a later count can be split by it.
 *  - `similarity`: among the methods nearest to the conversation's first message.
 *  - `dependency`: reused by a method that was selected.
 *  - `explore`: the exploration slot, a method nothing about the question picked.
 *  - `recent`: no question to rank by (a runtime start, a recall through the API), so the most recently approved.
 *  - `abstraction`: the abstract method a selected one was derived into (`metadata.derived_from` of a `role: abstract` method), pulled
 *    upward by the pyramid mount (`OPEN_SCIENCE_METHOD_PYRAMID_ENABLED`); never written while that switch is off.
 * `similarity`, `dependency` and `abstraction` say the method was meant for the work; the other two are exposure, and a card that was
 * exposure is not counted as passed over (`METHOD_RELEVANT_MOUNT_REASONS`).
 */
export const METHOD_MOUNT_REASONS = Object.freeze(['similarity', 'dependency', 'explore', 'recent', 'abstraction'])
export const METHOD_RELEVANT_MOUNT_REASONS = Object.freeze(['similarity', 'dependency', 'abstraction'])

/** What the researcher's reaction to a run that opened a method was. */
export const METHOD_APPLIED_OUTCOMES = Object.freeze(['corrected', 'clean'])

/**
 * @typedef {object} MethodObservation
 * @property {string} runId
 * @property {string} family   the run family, so a retry is not a second trajectory
 * @property {string} outcome  one of METHOD_OBSERVATION_OUTCOMES
 * @property {string} at       ISO timestamp
 * @property {boolean} [invoked]  the run called the method, not merely loaded it
 * @property {'corrected' | 'clean'} [applied]  set when the step is the researcher's reaction to a run that opened the method
 *   (`foldApplied`), whose family is `applied:<run id>`: a deliverable's observation never carries it
 * @property {string} [by]  a one-way key of the account the reaction was, on a record every account adds to (`OfficialPacks.recordApplied`),
 *   so the harm test can ask for corrections from more than one account (`minAccounts`)
 */

/**
 * @typedef {object} MethodRelation
 * @property {string} type
 * @property {string} target   the other method's id
 * @property {string} evidence
 * @property {string} proposedBy
 * @property {boolean} [resolved]
 */

/**
 * @typedef {object} MethodLearning
 * @property {string} digest
 * @property {{eligible: number, loaded: number, invoked: number, succeeded: number, read: number, carried?: number, explored?: number, appliedCorrected?: number, appliedClean?: number}} counts
 * @property {MethodObservation[]} observations
 * @property {MethodRelation[]} relations
 * @property {{count: number, dates: string[]}} [rewrites] corrective body changes over the method identity, across counter resets
 * @property {number} level  derived from `depends_on` by `computeMethodLevels` and written back by the consolidation pass (`foldLevel`)
 * @property {string|null} [lastReadAt]  when a run last read the body with nothing to attribute it to
 * @property {{key: string, at: string, version?: number}} [decided]  the group of methods this one was last decided in
 *   (`foldDecided`): the sha256 of the group's sorted `id@digest`, so an unchanged group is not read again
 * @property {{runs: number, bad: number, through?: string, by?: string[], crossed?: {runs: number, bad: number}}} [harmCarried]  what the
 *   harm test read of the observations a bounded record dropped (`trimObservations`), oldest first; it is read before the observations the
 *   record still holds. `through` is the newest `at` it dropped, before which no run's reaction is counted again (`foldApplied`); `by`
 *   the accounts among the dropped rejected runs, as many as `minAccounts` asks for
 */

/** @typedef {Partial<Record<keyof typeof METHOD_SCIENTIFIC_HARM_TEST, number>> & { minAccounts?: number }} HarmTestOptions
 *  the harm test's bounds, any of which may be replaced, and how many accounts the rejected runs up to the upper boundary must come from
 *  (`by`; 0, the default, asks for none) */

/**
 * @typedef {object} MethodProvenance
 * @property {string} origin   one of METHOD_ORIGINS
 * @property {string} [runId]
 * @property {string[]} [feedbackEventIds]
 * @property {boolean} [safetyRelated]
 * @property {boolean} [incident]   a confirmed incident this method contributed to
 * @property {string} [consolidatedBy]   `consolidate:<job id>`: a consolidation pass wrote or rewrote this body (a merge when `runId` is absent too)
 * @property {unknown} [evidence]   the quotations the lesson rests on (`storedEvidenceQuotes`)
 * @property {{methodId: string, digest?: string}[]} [mergedFrom]   the methods a merge folded together
 */

/**
 * @typedef {object} MethodRecord
 * @property {string} id
 * @property {string} name
 * @property {string} digest
 * @property {string} status
 * @property {readonly {name: string, digest: string}[]} dependencies
 * @property {readonly string[]} [derivedFrom]  for a `role: abstract` method, the library's methods it abstracts (`abstractMembersOf`);
 *   present only where the caller reads the pyramid (`OPEN_SCIENCE_METHOD_PYRAMID_ENABLED`)
 * @property {MethodLearning} learning
 * @property {MethodProvenance} provenance
 * @property {any} [scientific]  what became of the results produced under each revision (`methodFeedback.mjs`)
 * @property {readonly string[]} [revisions]  the content digests of every body the method has held, newest first
 * @property {string|null} [since]  when the body it holds now was written, for the rules that read an age
 */

/* ------------------------------------------------------------ the learning payload */

/** @param {string} digest @returns {MethodLearning} */
export function emptyLearning(digest) {
  return {
    digest,
    counts: { eligible: 0, loaded: 0, invoked: 0, succeeded: 0, read: 0 },
    observations: [],
    relations: [],
    level: 0,
    lastReadAt: null,
  }
}

/**
 * A learning payload without the keys it once carried and no reader has: the paired evaluation's `evaluations`, whose
 * stack was deleted on 2026-10-10 (no paid method on/off study). Records written before then still hold the key; nothing reads
 * it, so it is dropped on the next write rather than migrated.
 * @param {MethodLearning} learning
 * @returns {MethodLearning}
 */
export function withoutRetiredLearningKeys(learning) {
  if (!learning || typeof learning !== 'object' || !('evaluations' in learning)) return learning
  const { evaluations: _retired, ...rest } = /** @type {any} */ (learning)
  return rest
}

/**
 * Bring a learning payload onto a digest.
 *
 * Everything measured against the previous body is discarded, deliberately and
 * loudly: counters and observations both describe text that no longer exists. Relations survive because they are about the method's place in
 * the library, not about a particular wording. Corrective rewrite dates also survive: they describe the method identity.
 * @param {MethodLearning} learning
 * @param {string} digest
 * @returns {MethodLearning}
 */
export function resetLearningForDigest(learning, digest) {
  const current = learning ?? emptyLearning(digest)
  if (current.digest === digest) return current
  return { ...emptyLearning(digest), relations: current.relations ?? [], level: current.level ?? 0, ...(current.rewrites ? { rewrites: current.rewrites } : {}) }
}

/**
 * Record one run's use of the method.
 *
 * Keyed by run *family* rather than run id: a retry, a fork, and a repair round
 * are the same trajectory seen more than once, and counting them separately is
 * how three attempts at one task turn into a promotion.
 * @param {MethodLearning} learning
 * @param {MethodObservation} observation
 * @returns {MethodLearning}
 */
export function foldObservation(learning, observation) {
  const current = learning ?? emptyLearning('')
  if (!observation?.family || !METHOD_OBSERVATION_OUTCOMES.includes(observation.outcome)) return current
  const observations = [...(current.observations ?? [])]
  const existing = observations.findIndex((entry) => entry.family === observation.family)
  const isFirst = existing < 0
  if (isFirst) observations.push(observation)
  else observations[existing] = { ...observations[existing], ...observation }

  const counts = { ...current.counts }
  if (isFirst) {
    counts.loaded += 1
    if (observation.invoked) counts.invoked += 1
    if (METHOD_SUCCESS_OUTCOMES.includes(observation.outcome)) counts.succeeded += 1
  } else {
    const before = observations[existing]
    if (observation.invoked && !before.invoked) counts.invoked += 1
  }
  return { ...current, counts, observations }
}

/**
 * Count a run where the method was available and not chosen. Eligibility is the
 * denominator the selection quality is read against; without it a method that
 * is never picked looks the same as one that never applies.
 * @param {MethodLearning} learning
 * @returns {MethodLearning}
 */
export function foldEligible(learning) {
  const current = learning ?? emptyLearning('')
  return { ...current, counts: { ...current.counts, eligible: current.counts.eligible + 1 } }
}

/**
 * Count a run that read the body with nothing to attribute the reading to.
 *
 * Not an observation, and it must never become one. An observation carries a
 * deliverable's verdict, and the runs this counter exists for produce no
 * deliverable — they answer the researcher directly. Recording a verdict-less
 * reading as an observation would put it in `methodContribution`'s denominator
 * and move a success rate on no evidence.
 *
 * What it changes is the retirement question, and only the "unused" half of it.
 * `methodStrength` decays successful observations, so a method that only ever
 * reaches the non-delegating answer line has a strength of exactly 0 no matter
 * how often it is read, and reads to `retirementProposal` as idle. It is not
 * idle. A single timestamp rather than a list of them: the question this has to
 * answer is "was this read lately", which the most recent reading settles, and
 * a growing array of readings nobody can judge is a ledger that only gets
 * heavier. The timestamp moves forward only, so an out-of-order write from a
 * slow run cannot make a method look staler than it is.
 *
 * Both parameters admit `undefined` because both callers can supply it and the
 * body already answers for it: the mount path folds a reading into whatever
 * record the method has, which is nothing at all for a method mounted for the
 * first time, and the timestamp arrives from an event whose field is optional.
 * Declaring them required did not make them present — it only moved the
 * absence past the type checker and into a `TypeError` at the one call site
 * that matters.
 *
 * @param {MethodLearning | undefined} learning
 * @param {string | undefined} at  ISO timestamp of the reading
 * @returns {MethodLearning}
 */
export function foldRead(learning, at) {
  const current = learning ?? emptyLearning('')
  const readAt = Date.parse(at ?? '')
  if (Number.isNaN(readAt)) return current
  const previous = Date.parse(current.lastReadAt ?? '')
  return {
    ...current,
    counts: { ...current.counts, read: Number(current.counts?.read ?? 0) + 1 },
    lastReadAt: Number.isNaN(previous) || readAt > previous ? new Date(readAt).toISOString() : current.lastReadAt,
  }
}

/**
 * Count a finished run that carried the method's card to a model that answered.
 *
 * Not an observation and never a verdict: it is the denominator of one question only — how many times was this card
 * weighed — which `retirementProposal` sets against the opens (`invoked` and `read`). A method record from before the
 * counter existed has none, and starts from zero rather than from a guess about its past.
 * @param {MethodLearning | undefined} learning
 * @returns {MethodLearning}
 */
export function foldCarried(learning) {
  const current = learning ?? emptyLearning('')
  return { ...current, counts: { ...current.counts, carried: Number(current.counts?.carried ?? 0) + 1 } }
}

/**
 * Count a finished run that carried the method's card to a model that answered as exposure only: the exploration slot, or
 * a mount that had no question to rank by. Observability, and nothing a verdict is drawn from (`METHOD_COUNT_KINDS`).
 * @param {MethodLearning | undefined} learning
 * @returns {MethodLearning}
 */
export function foldExplored(learning) {
  const current = learning ?? emptyLearning('')
  return { ...current, counts: { ...current.counts, explored: Number(current.counts?.explored ?? 0) + 1 } }
}

/**
 * Record what became of one run that opened the method, from the researcher's own next words.
 *
 * The harm test could only read a deliverable's verdict, and the line most of the traffic is on — an answer in the
 * conversation — has no deliverable: a method learned there could ride in every prompt and never be judged. What that line
 * does produce is the researcher's reaction. `corrected` is a correction, preference or rejection that named this method (at
 * the body the run read: the caller checks); `clean` is the conversation moving on without one. Each is a step of the harm
 * test (`corrected` is a rejected step, `clean` an accepted one), under the family `applied:<run id>` so it never collides
 * with the deliverables of the same run and is one step per run however often it is recorded.
 *
 * Idempotent, and a correction is never taken back: a run recorded `clean` and corrected later becomes `corrected`; a run
 * recorded `corrected` stays so. A run no reaction is known for is not recorded at all: a missing check never reads as clean.
 *
 * Once ever, on a bounded record too. A record that let observations go (`trimObservations`) keeps the newest `at` it dropped
 * (`harmCarried.through`), and a reaction to a run it does not hold that began at or before that moment (`since`, the run's start,
 * which no reaction to it precedes; its `at` when not given) changes nothing: it may be one already read. The hourly settlement
 * re-reads its whole window, and a file delivered by a run is opened days later, so until 2026-11-03 every run a full record had
 * dropped was added back and read again on every pass (300 reactions in 72 hours on a record of 200 read as 400 runs at the
 * second pass and 700 at the fifth; review of 2026-11-03). What it costs: a run whose first reaction arrives after newer ones were
 * already let go of is not counted.
 *
 * @param {MethodLearning | undefined} learning
 * @param {{ runId: string, outcome: 'corrected' | 'clean', at: string, since?: string, by?: string }} applied  `by`: the account's
 *   one-way key, on a record every account adds to (`MethodObservation.by`)
 * @returns {MethodLearning}
 */
export function foldApplied(learning, applied) {
  const current = learning ?? emptyLearning('')
  const runId = String(applied?.runId ?? '')
  if (!runId || !METHOD_APPLIED_OUTCOMES.includes(/** @type {any} */ (applied?.outcome))) return current
  const family = `applied:${runId}`
  const observations = [...(current.observations ?? [])]
  const existing = observations.findIndex((entry) => entry.family === family)
  const counts = { ...current.counts }
  const outcome = applied.outcome === 'corrected' ? 'rejected' : 'accepted'
  const by = typeof applied.by === 'string' && applied.by ? { by: applied.by } : {}
  if (existing < 0) {
    const through = Date.parse(current.harmCarried?.through ?? '')
    if (Number.isFinite(through) && !(Date.parse(String(applied.since ?? applied.at ?? '')) > through)) return current
    observations.push({ runId, family, outcome, at: String(applied.at ?? ''), invoked: true, applied: applied.outcome, ...by })
  } else {
    if (observations[existing].applied === applied.outcome || observations[existing].applied === 'corrected') return current
    observations[existing] = { ...by, ...observations[existing], outcome, applied: 'corrected', at: String(applied.at ?? observations[existing].at ?? '') }
    counts.appliedClean = Math.max(0, Number(counts.appliedClean ?? 0) - 1)
  }
  const key = applied.outcome === 'corrected' ? 'appliedCorrected' : 'appliedClean'
  counts[key] = Number(counts[key] ?? 0) + 1
  return { ...current, counts, observations }
}

/**
 * Start the count of loads again, for a method that was stopped for never being opened and has been given back.
 * Everything else measured about the body stays: it is the same body, and only the verdict "carried twenty times and
 * not opened" was already spent on it. Without this the first hourly pass after a restore would stop it again.
 * @param {MethodLearning | undefined} learning
 * @returns {MethodLearning}
 */
export function restartCarried(learning) {
  const current = learning ?? emptyLearning('')
  if (!Number(current.counts?.carried ?? 0)) return current
  return { ...current, counts: { ...current.counts, carried: 0 } }
}

/**
 * Remember the group a method was last decided in, so the consolidation pass reads an unchanged group once.
 *
 * `key` is the group's (the sha256 of its sorted `id@digest`, `methodConsolidation.mjs`); a method is skipped when every
 * member of its group holds the group's current key at the current `version`, and a body that changes resets the
 * learning payload (`resetLearningForDigest`) and with it this stamp, which is the same event that changes the key.
 * @param {MethodLearning | undefined} learning
 * @param {{key: string, at: string, version?: number}} decided
 * @returns {MethodLearning}
 */
export function foldDecided(learning, decided) {
  const current = learning ?? emptyLearning('')
  if (!decided?.key || !decided?.at) return current
  const same = current.decided?.key === decided.key && current.decided?.version === decided.version
  return same ? current : { ...current, decided: { key: String(decided.key), at: String(decided.at), ...(decided.version != null ? { version: Number(decided.version) } : {}) } }
}

/**
 * The method's level in the library, as `computeMethodLevels` derives it, stored on the record.
 * @param {MethodLearning | undefined} learning
 * @param {number} level
 * @returns {MethodLearning}
 */
export function foldLevel(learning, level) {
  const current = learning ?? emptyLearning('')
  const next = Number.isSafeInteger(level) && level >= 0 ? level : 0
  return current.level === next ? current : { ...current, level: next }
}

/**
 * @param {MethodLearning} learning
 * @param {MethodRelation} relation
 * @returns {MethodLearning}
 */
export function foldRelation(learning, relation) {
  const current = learning ?? emptyLearning('')
  if (!METHOD_RELATION_TYPES.includes(relation?.type) || !relation?.target) return current
  const relations = [...(current.relations ?? [])]
  const existing = relations.findIndex((entry) => entry.type === relation.type && entry.target === relation.target)
  if (existing < 0) relations.push(relation)
  else relations[existing] = { ...relations[existing], ...relation }
  return { ...current, relations }
}

/**
 * Distinct run families whose outcome counts as a success: the deliveries it was learnt for, so the researcher's reaction to
 * a run that opened it (`foldApplied`) is not one of them.
 * @param {MethodLearning} learning @returns {string[]}
 */
export function successfulFamilies(learning) {
  const families = new Set()
  for (const observation of learning?.observations ?? []) {
    if (METHOD_SUCCESS_OUTCOMES.includes(observation.outcome) && !observation.applied) families.add(observation.family)
  }
  return [...families]
}

/**
 * The conflicts that still hold a method back.
 *
 * A conflict is recorded on both methods and nothing resolves it (`resolved` has no writer for a method relation), so it would hold a method
 * back for good even after the other one was retired. It holds one back only while the library would be telling a run two opposite things,
 * which is while the method it is with is in force. A caller that can look says which methods are (`isApproved`); a retired, still-candidate
 * or missing counterpart then holds nothing back. A caller that cannot look has every unresolved conflict count, as before.
 * @param {MethodRelation[]} relations
 * @param {(id: string) => boolean} [isApproved]  whether the method with this id is in force
 * @returns {MethodRelation[]}
 */
export function unresolvedConflicts(relations, isApproved) {
  return (relations ?? []).filter((relation) => relation.type === 'conflicts_with' && !relation.resolved
    && (!isApproved || isApproved(String(relation.target))))
}

/* ------------------------------------------------------------ strength and decay */

/**
 * Recency-weighted evidence that the method is still earning its place.
 *
 * The same exponential the memory subsystem uses for a fact's strength, over
 * the same tau, because "how much do we still believe this" is one question
 * whether the thing believed is a fact or a procedure.
 * @param {readonly MethodObservation[]} observations
 * @param {number} nowMs
 * @param {number} [tauDays]
 * @returns {number}
 */
export function methodStrength(observations, nowMs, tauDays = MEMORY_STRENGTH_TAU_DAYS) {
  let total = 0
  for (const observation of observations ?? []) {
    if (!METHOD_SUCCESS_OUTCOMES.includes(observation.outcome)) continue
    const at = Date.parse(observation.at ?? '')
    if (Number.isNaN(at)) continue
    const days = Math.max(0, (nowMs - at) / 86_400_000)
    total += Math.exp(-days / Math.max(1, tauDays))
  }
  return total
}

/**
 * Whether the runs that used a method show it making results worse.
 *
 * Wald's sequential probability-ratio test, read over the whole record each
 * time it is asked: the runs in the order they happened, each bad when its
 * deliverable was rejected, and the log-likelihood ratio of "harmful rate"
 * against "background rate" summed run by run. `harm` once the sum reaches the
 * upper boundary, from `minRuns` on; `clear` while the record as it stands is
 * at or below the lower boundary, or holds `maxRuns` runs without having
 * reached the upper one; `watching` otherwise. Only runs of the text the method
 * holds now count (`learning.digest`); an amendment starts a new test.
 *
 * `harm` is a decision and the reading stops at it. `clear` is not: it is where
 * the record stands, and every later run is read on top of it. Until 2026-11-03
 * the lower boundary and the cap ended the reading too, so three clean runs
 * first and nothing after them was ever read, for personal and official methods
 * alike (audit 2026-11-03, D3). Reading on needs no new error budget: under the
 * background rate the likelihood ratio is a martingale, so the chance that it
 * ever reaches the upper boundary, however long the record grows, is at most
 * α/(1−β) (Ville's inequality: 6.25% on these bounds; exactly 4.3% at the 25%
 * background rate, against 3.6% for the stopped test, and 0.06% at 10% for
 * both). What is bought: a 60% rate is found within 40 runs 98% of the time
 * (84% stopped), and within the 40 after three clean first runs 95% of the
 * time (never, stopped). What it costs is the other face of the same
 * martingale: this tests the method's rate over its record, not a change in it,
 * so a long clean record takes a long run of corrections to overturn. A test
 * restarted after each verdict, or read over a window that slides, has no
 * such bound and its false alarms grow with use (B3; `trimObservations`).
 *
 * Only observations where the method was *used* are read — `invoked`, which
 * `runMethodObservations` sets when the session called the method through the
 * `skill` tool or read its mounted file. A deliverable whose run merely had the
 * method in the directory and never opened it says nothing about the method:
 * on 2026-09-25 the only two observations production held were GEO writing
 * runs that carried a research method nobody read, and counting them would let
 * work the method never touched retire it, or clear it (audit 2026-09-26, L-G2).
 * Contribution still reads every mount, because it asks a different question —
 * whether carrying the text costs anything — and the build spec states it on
 * mounts.
 *
 * A step is bad when a deliverable of the run was rejected or the researcher
 * corrected the method's work in their next words (`foldApplied`), good when a
 * deliverable was accepted or repaired or the conversation moved on. The bounds
 * are the scientific axis's (`METHOD_SCIENTIFIC_HARM_TEST`): a researcher asking
 * for a change to what they were handed is ordinary work, so the delivery
 * axis's 10% background rate for a rejected package would retire methods for
 * being read in the course of normal research.
 *
 * This is the production detector of the 2026-09-21 ruling, and it is the only
 * statistic here that retires an inferred method: the runs are real work the
 * researcher already paid for, and a sequential test keeps its false-alarm rate
 * however often it is read.
 *
 * `minAccounts` (the official packs': two) moves the upper boundary's run to the
 * first one at which the rejected runs read so far come from that many accounts
 * (`by`): a body every account is given is not found harmful on one account's
 * corrections, however many, nor on a second account's one correction long
 * after the first account's ran the sum up. It only ever makes `harm` rarer, so
 * the bound above holds.
 *
 * @param {MethodLearning} learning
 * @param {HarmTestOptions} [options]
 * @returns {{state: 'harm'|'clear'|'watching', reason: 'upper-boundary'|'lower-boundary'|'window-exhausted'|'accumulating', runs: number, bad: number, llr: number}}
 */
export function methodHarmTest(learning, options = {}) {
  const bounds = { ...METHOD_SCIENTIFIC_HARM_TEST, ...options }
  const path = harmPath(learning?.harmCarried, learning?.observations, bounds)
  if (path.crossed) return { state: 'harm', reason: 'upper-boundary', ...path.crossed }
  const { runs, bad, llr } = path
  if (llr <= Math.log(bounds.beta / (1 - bounds.alpha)) + 1e-9) return { state: 'clear', reason: 'lower-boundary', runs, bad, llr }
  return { state: runs >= bounds.maxRuns ? 'clear' : 'watching', reason: runs >= bounds.maxRuns ? 'window-exhausted' : 'accumulating', runs, bad, llr }
}

/**
 * The harm test's walk: the carried part of a record (`harmCarried`), then its observations that used the method, oldest first, with
 * the first run from `minRuns` on whose sum reached the upper boundary with the rejected runs so far from `minAccounts` accounts
 * (`crossed`), if one did, and the accounts of the rejected runs read, as many as `minAccounts` asks for (`by`).
 * @param {MethodLearning['harmCarried']} carried @param {readonly MethodObservation[] | undefined} observations
 * @param {{ baseRate: number, harmRate: number, alpha: number, beta: number, minRuns: number, minAccounts?: number }} bounds
 * @returns {{ runs: number, bad: number, llr: number, by: string[], crossed: { runs: number, bad: number, llr: number } | null }}
 */
function harmPath(carried, observations, { baseRate, harmRate, alpha, beta, minRuns, minAccounts = 0 }) {
  const upper = Math.log((1 - beta) / alpha)
  const badStep = Math.log(harmRate / baseRate)
  const goodStep = Math.log((1 - harmRate) / (1 - baseRate))
  const sum = (/** @type {number} */ runs, /** @type {number} */ bad) => bad * badStep + (runs - bad) * goodStep
  const accounts = Math.max(0, Math.trunc(Number(minAccounts) || 0))
  let runs = Math.max(0, Math.trunc(Number(carried?.runs) || 0))
  let bad = Math.min(runs, Math.max(0, Math.trunc(Number(carried?.bad) || 0)))
  let llr = sum(runs, bad)
  /** @type {Set<string>} */
  const by = new Set((Array.isArray(carried?.by) ? carried.by : []).filter((key) => typeof key === 'string' && key).slice(0, accounts))
  const held = carried?.crossed ? { runs: Math.trunc(Number(carried.crossed.runs) || 0), bad: Math.trunc(Number(carried.crossed.bad) || 0) } : null
  let crossed = held ? { ...held, llr: sum(held.runs, held.bad) } : null
  for (const observation of usedObservations(observations)) {
    runs += 1
    const rejected = observation.outcome === 'rejected'
    if (rejected) bad += 1
    if (rejected && by.size < accounts && typeof observation.by === 'string' && observation.by) by.add(observation.by)
    llr += rejected ? badStep : goodStep
    // A small tolerance: two exact log steps must reach a boundary they sum to.
    if (!crossed && runs >= minRuns && by.size >= accounts && llr >= upper - 1e-9) crossed = { runs, bad, llr }
  }
  return { runs, bad, llr, by: [...by], crossed }
}

/** The observations the harm test reads — a known outcome of a run that used the method — oldest first. @param {readonly MethodObservation[] | undefined} observations */
function usedObservations(observations) {
  return [...(observations ?? [])]
    .filter((observation) => METHOD_OBSERVATION_OUTCOMES.includes(observation?.outcome) && observation.outcome !== 'opened' && observation?.invoked === true)
    .sort((left, right) => String(left.at ?? '').localeCompare(String(right.at ?? '')))
}

/**
 * Keep a record's newest `keep` observations, and carry what the harm test read of the ones it drops (`harmCarried`), so the test
 * goes on reading the whole record. A record cut to its last N without this starts the test at another run every time the window
 * moves, and a harmless body read that way is found harmful sooner or later: at the 25% background rate a 200-run window read after
 * every run read `harm` by run 400 in 86% of 2,000 seeded histories, stopped and whole-record reading alike (the official packs'
 * records, cut that way until 2026-11-03).
 *
 * An observation at or after `keepSince` is never dropped, however many there are: it is a run whose reaction the settlement may still
 * read again, and while it is held a reaction to it is folded into it (an acceptance that turns into a correction is read as one) and
 * not added beside it. Below that, the newest `at` dropped is kept (`through`), and no reaction to a run that began before it is counted
 * again (`foldApplied`).
 * @param {MethodLearning} learning @param {number} keep
 * @param {HarmTestOptions & { keepSince?: string | number }} [options] the bounds the carried part is read with, which must be the ones the
 *   record is tested with, and the start of the window a reaction may still be read again in
 * @returns {MethodLearning}
 */
export function trimObservations(learning, keep, options = {}) {
  const { keepSince, ...bounds } = options
  const observations = learning?.observations ?? []
  const surplus = observations.length - Math.max(0, Math.trunc(keep))
  if (!learning || surplus <= 0) return learning
  const order = observations.map((observation, index) => ({ observation, index }))
    .sort((left, right) => String(left.observation.at ?? '').localeCompare(String(right.observation.at ?? '')))
  const floor = typeof keepSince === 'number' ? keepSince : Date.parse(String(keepSince ?? ''))
  let drop = 0
  while (drop < surplus && !(Date.parse(String(order[drop].observation.at ?? '')) >= floor)) drop += 1
  if (!drop) return learning
  const dropped = new Set(order.slice(0, drop).map((entry) => entry.index))
  const path = harmPath(learning.harmCarried, observations.filter((_, index) => dropped.has(index)), { ...METHOD_SCIENTIFIC_HARM_TEST, ...bounds })
  const through = order.slice(0, drop).reduce((newest, entry) => Math.max(newest, Date.parse(String(entry.observation.at ?? '')) || -Infinity),
    Date.parse(learning.harmCarried?.through ?? '') || -Infinity)
  return {
    ...learning,
    observations: observations.filter((_, index) => !dropped.has(index)),
    harmCarried: { runs: path.runs, bad: path.bad, ...(Number.isFinite(through) ? { through: new Date(through).toISOString() } : {}),
      ...(path.by.length && !path.crossed ? { by: path.by } : {}), ...(path.crossed ? { crossed: { runs: path.crossed.runs, bad: path.crossed.bad } } : {}) },
  }
}

/**
 * Whether the results produced under one revision of a method show it regressing, and what the precise answer is.
 *
 * The same sequential test the delivery axis uses (`methodHarmTest`), read over the other axis with its own background
 * rate (`METHOD_SCIENTIFIC_HARM_TEST`: a researcher's correction is ordinary work and a rejected delivery is not): each
 * result version produced while the method was read is one trial, bad when a trusted recalculation did not reproduce it or
 * the researcher corrected it, good when a trusted recalculation did. A result nobody recalculated or corrected is not a
 * trial: it is unknown, and a missing check never reads as clean.
 *
 * Precise means to the revision. Entries are kept under the digest they were made under, so the answer names that one
 * body: the method is returned to the newest earlier body whose own record is not itself harmful (`rollback`, to its
 * digest), and stopped only when it has none (`retire`). It is a regression of this body against its predecessors, and
 * never a finding that the method caused anything: `methodFeedback.mjs` says why.
 *
 * Over the whole record: the versions the record let go of are read first, in the order they were read (`foldMethodFeedback`), and
 * the entries it holds after them, so a regression is decided where the upper boundary is reached and a clear reading is where the
 * record stands (`methodHarmTest`). Until 2026-11-03 the last sixty entries were read and nothing before them.
 *
 * @param {{ digest: string, revisions?: readonly string[], scientific: any, options?: Partial<Record<keyof typeof METHOD_SCIENTIFIC_HARM_TEST, number>> }} input
 *   `revisions`: every body the method has held, newest first (the current one among them)
 * @returns {{ state: 'regression' | 'watching' | 'clear', harm: ReturnType<typeof methodHarmTest>, action: 'rollback' | 'retire' | null,
 *   rollbackToDigest: string | null, evidence: string[] }}
 */
export function scientificRegression({ digest, revisions = [], scientific, options = {} }) {
  /** @param {string} body */
  const read = (body) => {
    const outcomes = scientificOutcomes(scientific, body)
    // What the record let go of (`foldMethodFeedback`: one character per version, in the order it was read — `s` reproduced, `a` not
    // reproduced or corrected, `n` neutral), as trials before what it holds: an empty `at` sorts first, and the sort keeps their order.
    const letGo = scientific?.carried?.[body]?.read
    const carried = [...(typeof letGo === 'string' && /^[san]*$/.test(letGo) ? letGo : '')].flatMap((code, index) => (code === 'n' ? []
      : [{ runId: `carried:${index}`, family: `carried:${index}`, outcome: code === 'a' ? 'rejected' : 'accepted', invoked: true, at: '' }]))
    // One result version is one trial: the version stands for the run and the family a delivery's observation carries.
    return { outcomes, harm: methodHarmTest({ ...emptyLearning(body), observations: [...carried, ...outcomes.map((outcome) => ({
      runId: outcome.versionId, family: outcome.versionId, outcome: outcome.polarity === 'against' ? 'rejected' : 'accepted', invoked: true, at: outcome.at }))] },
    { ...METHOD_SCIENTIFIC_HARM_TEST, ...options }) }
  }
  const current = read(digest)
  if (current.harm.state !== 'harm') {
    return { state: current.harm.state === 'clear' ? 'clear' : 'watching', harm: current.harm, action: null, rollbackToDigest: null, evidence: [] }
  }
  const earlier = revisions.filter((body) => body !== digest && isMethodDigest(body))
  const target = earlier.find((body) => read(body).harm.state !== 'harm') ?? null
  return {
    state: 'regression', harm: current.harm, action: target ? 'rollback' : 'retire', rollbackToDigest: target,
    evidence: current.outcomes.filter((outcome) => outcome.polarity === 'against').map((outcome) => outcome.entryId).slice(0, 8),
  }
}

/**
 * The newest evidence of a method being used, in milliseconds, or the time it was written when there is none.
 * @param {MethodRecord} method @returns {number}
 */
function lastActivityMs(method) {
  let latest = Number.NaN
  for (const observation of method?.learning?.observations ?? []) {
    const at = Date.parse(observation?.at ?? '')
    if (!Number.isNaN(at) && !(at <= latest)) latest = at
  }
  const read = Date.parse(method?.learning?.lastReadAt ?? '')
  if (!Number.isNaN(read) && !(read <= latest)) latest = read
  if (!Number.isNaN(latest)) return latest
  const since = Date.parse(method?.since ?? '')
  return Number.isNaN(since) ? 0 : since
}

/**
 * Which effective methods a library over its cap should give up, the least-used first.
 *
 * The consolidation pass stops these (a status with the reason written on it and one click to restore, never a deletion):
 * as many as it takes to get back under the cap. "Least used" is what the record can say without a verdict: the fewest
 * opens (`invoked` plus `read`), then the longest since anything touched the method (an observation, a reading, or when it
 * was written for one nobody has used), then the id so the order is the same on every read. A method the researcher stated
 * is given up last, and only ever as a proposal (`immediate: false`): an inferred one is the system's guess, a stated one
 * is an instruction. A method written recently is protected by that order and not by an exemption, so a cap that
 * evicts the untried would not guarantee the library only ever holds what it already had.
 *
 * This used to rank by contribution (successes against failures of a method's deliveries) and return a proposal nothing
 * read; the contribution clause went with the paired evaluation's contrast, which the owner declined (2026-10-23).
 * A safety-related method is ranked like any other: the flag is one the distillation run raises about its own output
 * (audit 2026-09-26, L-G2), and the build spec exempts a safety method from one clause only — disuse, which this is not
 * the outcome of: the cap is about the size of the library.
 *
 * @param {readonly MethodRecord[]} methods  the effective ones
 * @param {{cap?: number}} [options]
 * @returns {{id: string, immediate: boolean, opens: number, reason: string}[]}
 */
export function libraryEvictions(methods, options = {}) {
  const cap = options.cap ?? MAX_ACTIVE_LEARNED_METHODS
  const active = (methods ?? []).filter((method) => method?.status === 'approved')
  const excess = active.length - cap
  if (excess <= 0) return []
  const opens = (/** @type {MethodRecord} */ method) => Number(method.learning?.counts?.invoked ?? 0) + Number(method.learning?.counts?.read ?? 0)
  const stated = (/** @type {MethodRecord} */ method) => (method.provenance?.origin === 'explicit' ? 1 : 0)
  return [...active]
    .sort((left, right) => stated(left) - stated(right)
      || opens(left) - opens(right)
      || lastActivityMs(left) - lastActivityMs(right)
      || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
    .slice(0, excess)
    .map((method) => ({
      id: method.id,
      immediate: stated(method) === 0,
      opens: opens(method),
      reason: `the library holds ${active.length} effective methods against a cap of ${cap}, and this one is among the least used (${opens(method)} openings)`,
    }))
}

/* --------------------------------------------------------------- promotion */

/**
 * @typedef {object} PromotionOptions
 * @property {(id: string) => boolean} [isApproved]  whether a method is in force; a conflict with one that is not does not count (`unresolvedConflicts`)
 */

/**
 * One line of a promotion verdict as a code and its numbers, beside the
 * sentence. The sentences are the log's and the agent's; a researcher reads
 * these in their own language, and a page that pattern-matched the English to
 * translate it would break the first time a sentence was reworded.
 * @typedef {{ code: string, [key: string]: string | number | string[] }} PromotionDetail
 */

/**
 * Whether a method may be effective, and if not, exactly what is missing.
 *
 * Returns a verdict rather than performing anything: the caller writes the
 * revision, sends the notice, and keeps the rollback target.
 *
 * Hidden knowledge: until 2026-09-20 an inferred method also had to clear three
 * trajectories, two independent runs and a passing paired evaluation against a
 * live baseline before it took effect. In production it never once did: the
 * evaluation command defaulted to empty, so the evaluate job failed terminally
 * by name and every distilled method stayed `candidate` for good —
 * `evimed_product.documents` held zero effective methods. A page that says
 * "EviMed learns your way of working" and a gate that can never open are not a
 * cautious product, they are a false claim, and the cost of being wrong here
 * is one line in 最近变化 and one click to undo.
 *
 * So the evidence bar moved from promotion to demotion (owner ruling
 * 2026-09-20): a distilled method takes effect at once, marked new, and its own
 * runs are the thing that can take it away (`methodHarmTest`, read by
 * `retirementProposal`). The paired evaluation that was to keep running behind
 * it never did, and was deleted on 2026-10-10 (no paid method on/off study).
 * What still blocks effect is the one thing no measurement can repair: an
 * unresolved conflict with another method that is itself in force, where the
 * library would be telling the run two incompatible things
 * (`options.isApproved`; see `unresolvedConflicts` for a conflict with a method
 * that is not).
 * @param {MethodRecord} method
 * @param {PromotionOptions} [options]
 * @returns {{status: string, reasons: string[], missing: string[], missingDetails: PromotionDetail[]}}
 */
export function promotionVerdict(method, options = {}) {
  /** @type {string[]} */
  const reasons = []
  /** @type {string[]} */
  const missing = []
  /** @type {PromotionDetail[]} the same lines as `missing`, as codes, in the same order */
  const missingDetails = []
  /** @param {string} sentence @param {PromotionDetail} detail */
  const lack = (sentence, detail) => { missing.push(sentence); missingDetails.push(detail) }
  const learning = method?.learning ?? emptyLearning(method?.digest ?? '')

  const conflicts = unresolvedConflicts(learning.relations, options.isApproved)
  if (conflicts.length) {
    lack(`${conflicts.length} unresolved conflict(s) with ${conflicts.map((entry) => entry.target).join(', ')}`,
      { code: 'conflicts', count: conflicts.length, targets: conflicts.map((entry) => String(entry.target)) })
  }

  reasons.push(method?.provenance?.origin === 'explicit'
    ? 'explicit origin: the researcher stated this, so it takes effect immediately and is rolled back by restoring the previous revision'
    : 'learned from the researcher’s own work: it takes effect immediately, is marked new, and is retired when its own runs show it making results worse, or by one click')

  return { status: missing.length ? 'candidate' : 'approved', reasons, missing, missingDetails }
}

/* -------------------------------------------------------------- retirement */

/**
 * @typedef {object} RetirementOptions
 * @property {number} nowMs
 * @property {number} [tauDays]
 * @property {number} [minStrength]
 * @property {(id: string) => boolean} [isApproved]  whether a superseding method is effective
 * @property {number} [unusedAfterLoads]   runs that may carry the card without one opening the method before it is stopped; 0 never (`METHOD_UNUSED_RETIRE_LOADS`)
 * @property {number} [unprovenMergeMinCarried]  the same, for a merge nobody has proven (`METHOD_UNPROVEN_MERGE_MIN_CARRIED`)
 * @property {number} [unprovenMergeMaxAgeDays]  how old a merge may be with no use at all (`METHOD_UNPROVEN_MERGE_MAX_AGE_DAYS`)
 */

/**
 * A method a consolidation pass built by merging others (rather than one a run taught it, or one a pass only amended)
 * that has not cleared the harm test on runs that opened it. The originals it replaces stay in force beside it until it
 * has (`mergeCleared`), so building on it again only adds another version of the same lesson: between 2026-10-07 and
 * 10-12 the hourly pass built 27 of them out of three taught methods.
 * @param {MethodRecord} method @returns {boolean}
 */
export function isUnprovenMerge(method) {
  const provenance = /** @type {any} */ (method?.provenance ?? {})
  if (!String(provenance.consolidatedBy ?? '').startsWith('consolidate:') || provenance.runId) return false
  const cleared = method?.status === 'approved' && Boolean(method.learning) && method.learning.digest === method.digest
    && methodHarmTest(method.learning).state === 'clear'
  return !cleared
}

/**
 * Whether to propose retiring a method.
 *
 * Two carve-outs, both learned the hard way elsewhere in this system:
 *
 *  - A safety-related method is never proposed for retirement on grounds of
 *    disuse. Rarely needed is what a safety check looks like when it is working.
 *    That is the whole exemption (build spec §8.7: 「标了安全相关 — 永不因闲置
 *    提议」). It used to be checked first and returned early, which also
 *    exempted the method from the harm test and from the other
 *    outcome clauses — and `safetyRelated` is raised by the distillation run about
 *    its own output, so one self-declared word bought immunity from every
 *    outcome the library can observe (audit 2026-09-26, L-G2). Outcome clauses
 *    now read a safety method like any other; only the idle clause skips it.
 *  - A method implicated in a confirmed incident is retired immediately and
 *    does not wait for the nightly job or for a replacement.
 *
 * Retirement is a status, never a deletion, and one click restores it. A method the
 * system inferred is stopped at once by every branch that has evidence; one the
 * researcher stated is only proposed (`immediate: false`), and the proposal rides
 * on the pass's result. There is no other kind of proposal: a clause that was
 * computed every hour and acted on by nobody (contribution, over a contrast the
 * owner declined, 2026-10-23) was deleted rather than kept to look like a rule.
 * @param {MethodRecord} method
 * @param {RetirementOptions} options
 * @returns {{propose: boolean, immediate: boolean, code: string, reason: string, strength: number, runs?: number, rejected?: number, replacement?: string,
 *   action?: 'rollback' | 'retire', rollbackToDigest?: string | null, evidence?: string[]}}
 *   `code` names the branch that decided, for a sentence in the reader's language;
 *   `reason` is the log's.
 */
export function retirementProposal(method, options) {
  const learning = method?.learning ?? emptyLearning(method?.digest ?? '')
  const strength = methodStrength(learning.observations, options.nowMs, options.tauDays)
  if (method?.provenance?.incident) {
    return { propose: true, immediate: true, code: 'incident', reason: 'implicated in a confirmed incident', strength }
  }
  if (method?.status === 'retired') return { propose: false, immediate: false, code: 'already_retired', reason: 'already retired', strength }
  // The scientific axis. The results produced while this revision was read were found wrong at a rate the sequential
  // test reads as worse than working without it (`scientificRegression`): not reproduced by a trusted recalculation, or
  // corrected by the researcher. The answer is to the revision: the exact earlier body that is not itself harmful, and a
  // stop only when there is none. Immediate for a method the system inferred, a proposal for one the researcher stated
  // (the same line the delivery-axis detector below draws), and never a claim of cause.
  const regression = method?.scientific
    ? scientificRegression({ digest: method.digest, revisions: method.revisions ?? [], scientific: method.scientific }) : null
  if (regression?.state === 'regression') {
    return {
      propose: true,
      immediate: method?.provenance?.origin !== 'explicit',
      code: 'scientific_regression',
      action: regression.action ?? 'retire',
      rollbackToDigest: regression.rollbackToDigest,
      evidence: regression.evidence,
      runs: regression.harm.runs,
      rejected: regression.harm.bad,
      reason: `${regression.harm.bad} of the ${regression.harm.runs} results produced while this revision was read were not reproduced by a trusted recalculation or were corrected, which the sequential test reads as worse than its predecessors; association, not cause`,
      strength,
    }
  }
  // The production detector (`methodHarmTest`). An inferred method whose own
  // runs cross the harm boundary is retired now: it is effective from the
  // moment it was learned, and each further run is another deliverable
  // carrying the harm. A method the researcher stated
  // themselves is an instruction, so it is only proposed.
  const harm = learning.digest === method?.digest ? methodHarmTest(learning) : null
  if (harm?.state === 'harm') {
    return {
      propose: true,
      immediate: method?.provenance?.origin !== 'explicit',
      code: 'harm',
      runs: harm.runs,
      rejected: harm.bad,
      reason: `${harm.bad} of the ${harm.runs} runs that mounted this revision were rejected, which the sequential test reads as worse than working without it`,
      strength,
    }
  }
  const unusedAfter = options.unusedAfterLoads ?? METHOD_UNUSED_RETIRE_LOADS
  const carriedRuns = Number(learning.counts?.carried ?? 0)
  const opens = Number(learning.counts?.invoked ?? 0) + Number(learning.counts?.read ?? 0)
  // A merge nobody has proven expires. It was held back until the harm test cleared it, and the test needs runs that opened
  // it, which a library nobody opens never supplies: one stuck merge froze relations, merges and dedup for its whole
  // group for good. It is proven by being opened, so it goes when the runs that carried it never opened it, or when it
  // has stood for two weeks with no use of any kind. The sources it was built from are still there, so nothing is lost.
  if (isUnprovenMerge(method) && opens === 0 && !method?.provenance?.safetyRelated) {
    const minCarried = options.unprovenMergeMinCarried ?? METHOD_UNPROVEN_MERGE_MIN_CARRIED
    const maxAgeDays = options.unprovenMergeMaxAgeDays ?? METHOD_UNPROVEN_MERGE_MAX_AGE_DAYS
    const sinceMs = Date.parse(method?.since ?? '')
    const ageDays = Number.isNaN(sinceMs) ? null : Math.max(0, (options.nowMs - sinceMs) / 86_400_000)
    if (minCarried > 0 && carriedRuns >= minCarried && learning.digest === method?.digest) {
      return { propose: true, immediate: true, code: 'unproven_merge_expired', runs: carriedRuns, strength,
        reason: `a merge the consolidation pass built, carried in ${carriedRuns} runs and never opened (limit ${minCarried})` }
    }
    if (maxAgeDays > 0 && ageDays !== null && ageDays >= maxAgeDays) {
      return { propose: true, immediate: true, code: 'unproven_merge_expired', strength,
        reason: `a merge the consolidation pass built, ${ageDays.toFixed(0)} days old and not used once (limit ${maxAgeDays} days)` }
    }
  }
  // Carried again and again, never opened (owner ruling of 2026-10-12 after the live audit: eight cards in a run, one run in fifty
  // opening any). The harm test above reads only runs that opened the method, so a method the work never reaches for is invisible to
  // it and rides in every prompt for good. It is stopped on the one fact
  // that says so: `carried` runs the model answered in, and not one open (`invoked` or `read`). The reason is written on the
  // method and a restore starts the count again, so a method that was merely waiting for its kind of question costs the
  // researcher one click. A method the researcher stated is only proposed, a safety method is exempt as it is from disuse, and
  // counts about another body of the method say nothing about this one.
  if (unusedAfter > 0 && carriedRuns >= unusedAfter && opens === 0 && learning.digest === method?.digest && !method?.provenance?.safetyRelated) {
    return {
      propose: true,
      immediate: method?.provenance?.origin !== 'explicit',
      code: 'never_opened',
      runs: carriedRuns,
      reason: `its card was in front of the model in ${carriedRuns} runs and no run opened the method (limit ${unusedAfter})`,
      strength,
    }
  }
  // A `supersedes` relation held by this method names the method that replaced it (`METHOD_RELATION_TYPES`).
  const superseded = (learning.relations ?? []).filter((relation) => relation.type === 'supersedes')
  const replacement = superseded.find((relation) => !options.isApproved || options.isApproved(relation.target))
  const minStrength = options.minStrength ?? 0.5
  // Outcomes first, then recency: a method that is mounted constantly and whose deliveries keep being refused has a high
  // strength, and the harm test above is what reads it; this clause only ever stops something that is also idle.
  if (strength >= minStrength) {
    return { propose: false, immediate: false, code: 'in_use', reason: `still in use (strength ${strength.toFixed(2)})`, strength }
  }
  // Read lately, with nothing to show for it.
  //
  // The clauses above this one read outcomes, and a run that delegates
  // nothing produces none — so a method used exclusively by the non-delegating
  // answer line arrives here with a strength of exactly 0 and is
  // indistinguishable from one nobody has opened in a year. That is the whole
  // reason `read` is counted separately, and this is the only place it is
  // allowed to change an answer.
  //
  // Deliberately below the harm test, not above it: a method whose
  // packages keep being refused must still be stopped no matter how often it
  // is read. Being read is evidence of not being idle, never evidence of being
  // good.
  //
  // The window is the strength decay's own, so "recently" means one thing in
  // this module. A reading older than that stops protecting anything, which is
  // what keeps a single ancient timestamp from pinning a method forever.
  const tauDays = options.tauDays ?? MEMORY_STRENGTH_TAU_DAYS
  const lastReadMs = Date.parse(learning.lastReadAt ?? '')
  const readDays = Number.isNaN(lastReadMs) ? null : Math.max(0, (options.nowMs - lastReadMs) / 86_400_000)
  if (readDays !== null && readDays <= tauDays) {
    return {
      propose: false,
      immediate: false,
      code: 'recently_read',
      reason: `read ${readDays.toFixed(1)} days ago by a run that delegated nothing, so it has no outcomes and a strength of 0 without being idle`,
      strength,
    }
  }
  if (!replacement) {
    return { propose: false, immediate: false, code: 'no_replacement', reason: 'unused, but nothing validated replaces it; retiring it would remove a capability rather than a duplicate', strength }
  }
  // The one clause a safety method is exempt from: this is the disuse proposal,
  // and rarely invoked is what a working safety check looks like.
  if (method?.provenance?.safetyRelated) {
    return { propose: false, immediate: false, code: 'safety_related', reason: 'safety-related: rarely invoked is what a working safety check looks like, so it is never proposed for disuse', strength }
  }
  // Acted on, not only proposed (it was unreachable while no pass recorded `supersedes`, and a proposal nobody read after):
  // idle, replaced by a method that is in force, and the researcher can restore it in one click. One the researcher
  // stated is still only proposed.
  return { propose: true, immediate: method?.provenance?.origin !== 'explicit', code: 'superseded', replacement: replacement.target,
    reason: `unused (strength ${strength.toFixed(2)}) and superseded by ${replacement.target}`, strength }
}

/* ------------------------------------------------------ what a rewrite must keep */

/** How many stored evidence quotes one method is read for, and how long a quote may be: the bound on a check, not a policy. */
const STORED_QUOTES_LIMIT = 20
/**
 * How long a stored evidence quotation may be, in characters. Two is enough since 2026-10-25: 「太长了」 is a good follow-up and the
 * rule sentence carries its meaning; the quotation only proves the person said it, and a quotation that short is kept only when it is the
 * researcher's own reaction (`verifiedEvidence`, `methodDistillationRuns.mjs`), because two characters of anything else are in any text.
 */
export const METHOD_EVIDENCE_QUOTE_LENGTH = Object.freeze({ min: 2, max: 600 })
const STORED_QUOTE_LENGTH = METHOD_EVIDENCE_QUOTE_LENGTH
/**
 * A rewrite of a method must keep the stored quotations its body carries, from this length: eight characters are words a rewrite
 * would be wrong to rephrase; two or three are inside half the sentences of the language, and a body that happens to hold 「太长」 would
 * refuse every rewording of itself. The short ones stay on the record (`provenance.evidence`) and are not asked of the body.
 */
const BODY_QUOTE_MIN = 8

/** @param {unknown} text @returns {string} */
const squashed = (text) => String(text ?? '').replace(/\s+/g, ' ').trim()

/**
 * The quotations a method's record stores as the evidence it rests on: `provenance.evidence`, each entry a string or an
 * object with a `quote`, the run's verbatim words that the distillation run was required to quote and the contract
 * checked against the excerpt. Bounded and cleaned, and empty for a record that stores none (the ones written before
 * the distillation kept them).
 * @param {{evidence?: unknown} | null | undefined} provenance
 * @returns {string[]}
 */
export function storedEvidenceQuotes(provenance) {
  const entries = Array.isArray(provenance?.evidence) ? provenance.evidence : []
  /** @type {string[]} */
  const quotes = []
  for (const entry of entries) {
    const text = squashed(typeof entry === 'string' ? entry : /** @type {any} */ (entry)?.quote)
    if (text.length < STORED_QUOTE_LENGTH.min || text.length > STORED_QUOTE_LENGTH.max || quotes.includes(text)) continue
    quotes.push(text)
    if (quotes.length >= STORED_QUOTES_LIMIT) break
  }
  return quotes
}

/**
 * Whether a learned method's card may say it was verified (`OPEN_SCIENCE_METHOD_CARD_EVIDENCE_ENABLED`). The rule: its counters are about the
 * body it holds now (`learning.digest === contentDigest`; they restart at every body change, `resetLearningForDigest`), and since that change at
 * least one run that opened it was followed by a clean reaction (`counts.appliedClean >= 1`) and none by a correction
 * (`counts.appliedCorrected === 0`). Read off the stored counters only; nothing is asked.
 * @param {any} payload a learned method document's payload @returns {boolean}
 */
export function methodCardVerified(payload) {
  const learning = payload?.learning
  if (!learning || !payload?.contentDigest || learning.digest !== payload.contentDigest) return false
  return Number(learning.counts?.appliedClean ?? 0) >= 1 && Number(learning.counts?.appliedCorrected ?? 0) === 0
}

/**
 * What a learned method's card carries beyond when it applies (`OPEN_SCIENCE_METHOD_CARD_EVIDENCE_ENABLED`): the first quotations it rests on
 * (`storedEvidenceQuotes` of `provenance.evidence`), the first situations it was declared not to be for (`scope.counterexamples`), each clipped
 * to a card's line (`LEARNED_METHOD_CARD_FACTS`), and `verified` (`methodCardVerified`). Outside SKILL.md, so nothing that hashes the method
 * moves when a card does. Corrective rewrites retain their identity-wide count and latest date here; the method page keeps all dates.
 * @param {any} payload @returns {{ evidence: string[], counterexamples: string[], verified: boolean, rewrites?: {count: number, dates: string[]} }}
 */
export function methodCardFacts(payload) {
  const evidence = storedEvidenceQuotes(payload?.provenance).map(clipCardFact).filter(Boolean).slice(0, LEARNED_METHOD_CARD_FACTS.evidence)
  const counterexamples = (Array.isArray(payload?.scope?.counterexamples) ? payload.scope.counterexamples : [])
    .filter((/** @type {unknown} */ entry) => typeof entry === 'string').map(clipCardFact).filter(Boolean).slice(0, LEARNED_METHOD_CARD_FACTS.counterexamples)
  return { evidence, counterexamples, verified: methodCardVerified(payload),
    ...(payload?.learning?.rewrites ? { rewrites: { count: payload.learning.rewrites.count, dates: payload.learning.rewrites.dates.slice(-1) } } : {}) }
}

/**
 * Whether a rewrite of a method (a merge's canonical body, or an amendment) still carries what the method stored: every
 * `## Verification` and `## Constraints` item (`preservedSectionsIntact`), and every evidence quotation the method's own
 * body carries (from `BODY_QUOTE_MIN` characters). A stored quotation that sits in the body is part of what the method says, and a rewrite that rephrases it
 * has moved the method away from the words it was learnt from; one the body does not carry is held by the record
 * (`provenance.evidence`, which a merge passes on to its canonical method), so the body is not asked to repeat it.
 * Code, no model: the whole check is containment of normalised text, decided before the rewrite is written.
 * @param {{body?: string, provenance?: {evidence?: unknown}}} source  the method before the rewrite
 * @param {string} afterBody  the rewritten body
 * @returns {{ok: boolean, dropped: string[], quotesDropped: string[]}}
 */
export function bodyPreservation(source, afterBody) {
  const items = preservedSectionsIntact(String(source?.body ?? ''), String(afterBody ?? ''))
  const before = squashed(source?.body)
  const after = squashed(afterBody)
  const quotesDropped = storedEvidenceQuotes(source?.provenance).filter((quote) => quote.length >= BODY_QUOTE_MIN && before.includes(quote) && !after.includes(quote))
  return { ok: items.ok && quotesDropped.length === 0, dropped: items.dropped, quotesDropped }
}

/* -------------------------------------------------------------- the graph */

/**
 * Graph checks read only identity, status and edges, not a record's learning or provenance.
 * @typedef {Pick<MethodRecord, 'name' | 'digest' | 'status' | 'dependencies' | 'derivedFrom'>} MethodGraphNode
 */

/**
 * @typedef {object} MethodGraphIssue
 * @property {string} code
 * @property {string} message
 * @property {string} [method]
 */

/**
 * The methods of the library an abstract method abstracts: the names its `metadata.derived_from` lists, read only when its
 * `metadata.role` is `abstract` (the builder writes an `abstract_pattern` that way and does not list the members in
 * `depends_on`, `capability-skills/method-relations/SKILL.md`), and only those that are names in `names`. On any other method
 * `derived_from` names the runs and feedback events it was learnt from, never methods, so it is not read at all.
 *
 * `derived_from` is a comma-separated list of identifiers; a member may be written as its name, as `method:<name>`, as its id
 * `method:learned:<name>`, and with an `@sha256:…` pin. A closed reading of identifiers the platform mints, never of prose.
 * @param {{metadata?: Record<string, unknown>} | null | undefined} frontmatter
 * @param {Iterable<string>} names the method names the library holds
 * @returns {string[]}
 */
export function abstractMembersOf(frontmatter, names) {
  const metadata = frontmatter?.metadata
  if (!metadata || metadata.role !== 'abstract' || typeof metadata.derived_from !== 'string') return []
  const known = names instanceof Set ? names : new Set(names ?? [])
  /** @type {string[]} */
  const members = []
  for (const token of metadata.derived_from.split(',')) {
    let name = token.trim()
    const at = name.indexOf('@')
    if (at >= 0) name = name.slice(0, at)
    for (const prefix of ['method:learned:', 'method:']) {
      if (name.startsWith(prefix)) { name = name.slice(prefix.length); break }
    }
    if (name && name !== /** @type {any} */ (frontmatter)?.name && known.has(name) && !members.includes(name)) members.push(name)
  }
  return members
}

/**
 * Level, as SkillPyramid derives it: a method with no dependencies sits at 0,
 * and anything else sits one above the highest thing it reuses.
 *
 * An abstract method's members (`derivedFrom`, present only where the caller reads the pyramid) count as what it stands on:
 * its level is one above the highest of them, the paper's formula. A record without `derivedFrom` is read as before.
 *
 * Not read from `metadata.role`. The role is a label a model writes; the level
 * is a fact about the graph, and when the two disagree the graph is right.
 * @param {readonly MethodGraphNode[]} methods
 * @returns {{levels: Map<string, number>, cycles: string[][]}}
 */
export function computeMethodLevels(methods) {
  /** @type {Map<string, MethodGraphNode>} */
  const byName = new Map()
  for (const method of methods ?? []) byName.set(method.name, method)
  /** @type {Map<string, number>} */
  const levels = new Map()
  /** @type {string[][]} */
  const cycles = []
  /** @type {Map<string, number>} */
  const state = new Map()

  /** @param {string} name @param {string[]} path @returns {number} */
  const visit = (name, path) => {
    if (levels.has(name)) return /** @type {number} */ (levels.get(name))
    if (state.get(name) === 1) {
      cycles.push([...path.slice(path.indexOf(name)), name])
      return 0
    }
    state.set(name, 1)
    const method = byName.get(name)
    let level = 0
    const below = [...(method?.dependencies ?? []).map((dependency) => dependency.name), ...(method?.derivedFrom ?? [])]
    for (const lower of below) {
      if (!byName.has(lower)) continue
      level = Math.max(level, visit(lower, [...path, name]) + 1)
    }
    state.set(name, 2)
    levels.set(name, level)
    return level
  }

  for (const method of methods ?? []) visit(method.name, [])
  return { levels, cycles }
}

/** @param {MethodRecord} method @param {readonly MethodRecord[]} methods @returns {number} */
export function methodLevel(method, methods) {
  return computeMethodLevels(methods).levels.get(method?.name) ?? 0
}

/**
 * Everything about the shape of the library that code can decide.
 *
 * Multiple parents are legal — a shared atomic method reused by four functional
 * ones is the whole point of extracting it — so this checks for cycles and
 * dangling pins, not for a tree.
 * @param {readonly MethodGraphNode[]} methods
 * @returns {{ok: boolean, issues: MethodGraphIssue[], levels: Map<string, number>}}
 */
export function validateMethodGraph(methods) {
  /** @type {MethodGraphIssue[]} */
  const issues = []
  const list = methods ?? []
  /** @type {Map<string, MethodGraphNode>} */
  const byName = new Map()
  for (const method of list) {
    if (byName.has(method.name)) {
      issues.push({ code: 'method_graph_duplicate_name', message: `Two methods are named ${method.name}; the loader addresses a method by name and only the first would ever load.`, method: method.name })
    }
    byName.set(method.name, method)
  }
  /** @type {Map<string, Set<string>>} */
  const digestsByName = new Map()
  for (const method of list) {
    const digests = digestsByName.get(method.name) ?? new Set()
    digests.add(method.digest)
    digestsByName.set(method.name, digests)
  }
  for (const method of list) {
    for (const dependency of method.dependencies ?? []) {
      if (!isMethodDigest(dependency.digest)) {
        issues.push({ code: 'method_graph_digest_unparsable', message: `${method.name} pins ${dependency.name} to ${JSON.stringify(dependency.digest)}, which is not a sha256 digest.`, method: method.name })
        continue
      }
      const known = digestsByName.get(dependency.name)
      if (!known) {
        issues.push({ code: 'method_graph_dangling_dependency', message: `${method.name} reuses ${dependency.name}, which is not in the library.`, method: method.name })
        continue
      }
      if (!known.has(dependency.digest)) {
        issues.push({ code: 'method_graph_digest_moved', message: `${method.name} pins ${dependency.name} at a revision that no longer exists; re-pin it or the reuse reference points at text nobody has.`, method: method.name })
      }
    }
    if (method.status === 'approved') {
      for (const dependency of method.dependencies ?? []) {
        const target = byName.get(dependency.name)
        if (target && target.status !== 'approved') {
          issues.push({ code: 'method_graph_dependency_not_effective', message: `${method.name} is effective but reuses ${dependency.name}, which is ${target.status}; the reference would resolve to nothing at mount time.`, method: method.name })
        }
      }
    }
  }
  const { levels, cycles } = computeMethodLevels(list)
  for (const cycle of cycles) {
    issues.push({ code: 'method_graph_cycle', message: `Reuse cycle: ${cycle.join(' -> ')}.`, method: cycle[0] })
  }
  return { ok: issues.length === 0, issues, levels }
}

/**
 * Shape checks on one relation the analyser proposed.
 *
 * The analyser's assignment is authoritative for the builder — SkillPyramid is
 * explicit that the builder may not change `ASSIGNMENT` or `RELATION_TYPE` —
 * so this is the only place a proposed relation is refused, and it refuses on
 * shape alone.
 * @param {MethodRelation} relation
 * @param {(id: string) => boolean} [exists]
 * @returns {MethodGraphIssue[]}
 */
export function relationIssues(relation, exists) {
  /** @type {MethodGraphIssue[]} */
  const issues = []
  if (!METHOD_RELATION_TYPES.includes(relation?.type)) {
    issues.push({ code: 'method_relation_type_unknown', message: `${JSON.stringify(relation?.type ?? null)} is not one of ${METHOD_RELATION_TYPES.join(', ')}.` })
  }
  if (!relation?.target) {
    issues.push({ code: 'method_relation_target_missing', message: 'A relation names no target.' })
  } else if (exists && !exists(relation.target)) {
    issues.push({ code: 'method_relation_target_unknown', message: `Relation target ${relation.target} is not a known method.` })
  }
  if (typeof relation?.evidence !== 'string' || !relation.evidence.trim()) {
    issues.push({ code: 'method_relation_evidence_missing', message: 'A relation must carry the evidence the analyser used, or the builder is acting on an assertion.' })
  }
  if (typeof relation?.proposedBy !== 'string' || !relation.proposedBy.trim()) {
    issues.push({ code: 'method_relation_unattributed', message: 'A relation must record which job proposed it.' })
  }
  return issues
}

/** Every issue code this module can raise, for the same reason methodSkill has one. */
export const METHOD_GRAPH_ISSUE_CODES = Object.freeze([
  'method_graph_duplicate_name',
  'method_graph_digest_unparsable',
  'method_graph_dangling_dependency',
  'method_graph_digest_moved',
  'method_graph_dependency_not_effective',
  'method_graph_cycle',
  'method_relation_type_unknown',
  'method_relation_target_missing',
  'method_relation_target_unknown',
  'method_relation_evidence_missing',
  'method_relation_unattributed',
])
