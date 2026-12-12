// Finite invariants of E7 §D1 that the R-INV battery (INV-1 … INV-36) did not cover, each proved by enumerating its whole
// space (2026-12-11). Ids are the register's (`register.json`); an exhaustive proof reports the size it enumerated and fails on 0.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { EVIDENCE_STATES, PLAN_ITEM_STATES, CLAIM_TIERS, transition, transitionEvents } from "../../../../packages/domain/src/states.mjs";
import { SEMANTIC_BASES, mergeFact, semanticBasisRank } from "../../../../packages/domain/src/dataSemantics.mjs";
import { GEO_ORDER_STATES } from "../../../../packages/domain/src/geoVocabulary.mjs";
import { VCR_INTENDED_USES } from "../../../../packages/domain/src/vcrVocabulary.mjs";
import { ORDER_TRANSITIONS } from "../../src/geoMarket.mjs";
import { GEO_ORDER_ARTICLE_LIVE_STATES } from "../../src/geoPersistence.mjs";
import { VCR_SEALED_USES, vcrEffectiveSeal } from "../../src/vcrSeal.mjs";

const SERVER_SRC = path.resolve(import.meta.dirname, "../../src");

/** Breadth-first reachability over a successor function. @param {string} from @param {(state: string) => string[]} next */
function reachable(from, next) {
  const seen = new Set([from]);
  const queue = [from];
  while (queue.length) for (const to of next(/** @type {string} */ (queue.shift()))) if (!seen.has(to)) { seen.add(to); queue.push(to); }
  return seen;
}

/** @param {'planItem'|'evidence'|'claimTier'} table @param {string} state */
const successors = (table, state) => transitionEvents(table, state).map((event) => transition(table, state, event));

test("E7-SM-TABLES every state table of states.mjs names only its own states, its terminals are absorbing, and every non-terminal can end (exhaustive)", () => {
  let cells = 0;
  for (const [table, vocabulary, terminals] of /** @type {const} */ ([
    ["planItem", PLAN_ITEM_STATES, ["failed"]],
    ["evidence", EVIDENCE_STATES, ["verified", "rejected"]],
  ])) {
    for (const state of vocabulary) {
      for (const to of successors(table, state)) { assert.ok(vocabulary.includes(to), `${table}: ${state} → ${to} is not a state`); cells += 1; }
      const isTerminal = transitionEvents(table, state).length === 0;
      assert.equal(isTerminal, terminals.includes(state), `${table}: ${state} terminal is ${isTerminal}`);
      if (!isTerminal) assert.ok([...reachable(state, (from) => successors(table, from))].some((to) => terminals.includes(to)), `${table}: ${state} can never end`);
    }
    // Every state is reachable from the first one: no declared state is dead.
    assert.deepEqual([...reachable(vocabulary[0], (from) => successors(table, from))].sort(), [...vocabulary].sort(), `${table}: unreachable states`);
  }
  // claimTier is a label, not a machine: no terminal, and every tier reaches every other (through `unverified`).
  for (const tier of CLAIM_TIERS) {
    assert.ok(transitionEvents("claimTier", tier).length > 0, `claimTier ${tier} is a dead end`);
    assert.deepEqual([...reachable(tier, (from) => successors("claimTier", from))].sort(), [...CLAIM_TIERS].sort());
    cells += 1;
  }
  assert.ok(cells >= 20, `enumerated ${cells} cells`);
});

test("E7-P1 a weaker basis never replaces a stronger value, the stored basis never weakens, and at most three statements are contested (exhaustive, 36 cases)", () => {
  const values = ["a", "b"];
  let cases = 0;
  for (const have of SEMANTIC_BASES) for (const come of SEMANTIC_BASES) for (const sameValue of [true, false]) for (const contestedBefore of [0, 3]) {
    cases += 1;
    const current = { value: values[0], basis: have, at: "2026-01-01T00:00:00Z",
      ...(contestedBefore ? { contested: [1, 2, 3].map((n) => ({ value: `c${n}`, basis: "model_inferred", at: "2026-01-01T00:00:00Z" })) } : {}) };
    const incoming = { value: sameValue ? values[0] : values[1], basis: come, at: "2026-01-02T00:00:00Z" };
    const { fact, outcome } = mergeFact(current, incoming);
    assert.ok(semanticBasisRank(fact.basis) >= semanticBasisRank(have), `${have} ← ${come}: the stored basis weakened to ${fact.basis}`);
    if (!sameValue && semanticBasisRank(come) < semanticBasisRank(have)) {
      assert.equal(fact.value, current.value, `${have} ← ${come}: a weaker basis replaced the value`);
      assert.equal(outcome, "kept_stronger");
    }
    if (!sameValue && semanticBasisRank(come) >= semanticBasisRank(have)) assert.equal(fact.value, incoming.value);
    assert.ok((fact.contested ?? []).length <= 3, "contested stays at most three");
  }
  assert.equal(cases, 36);
});

test("E7-SM-GEO-ORDER the order machine's keys are its vocabulary, every state is reachable from planned, refunded and lost are the only absorbing states, and every state can end (exhaustive, 13 × 13)", () => {
  assert.deepEqual(Object.keys(ORDER_TRANSITIONS).sort(), [...GEO_ORDER_STATES].sort(), "the table's keys are GEO_ORDER_STATES (E7-S7)");
  let pairs = 0;
  for (const from of GEO_ORDER_STATES) for (const to of GEO_ORDER_STATES) {
    pairs += 1;
    if (ORDER_TRANSITIONS[/** @type {keyof typeof ORDER_TRANSITIONS} */ (from)].includes(to)) assert.ok(GEO_ORDER_STATES.includes(to));
  }
  assert.equal(pairs, 169);
  const next = (/** @type {string} */ state) => [...ORDER_TRANSITIONS[/** @type {keyof typeof ORDER_TRANSITIONS} */ (state)]];
  assert.deepEqual([...reachable("planned", next)].sort(), [...GEO_ORDER_STATES].sort());
  const absorbing = GEO_ORDER_STATES.filter((state) => next(state).length === 0);
  assert.deepEqual(absorbing.sort(), ["lost", "refunded"]);
  for (const state of GEO_ORDER_STATES) assert.ok([...reachable(state, next)].some((to) => absorbing.includes(to)), `${state} can never end`);
});

test("E7-C22 the order states the code counts as live for an article are the database's unique-index set plus exactly `problem`, from one source", async () => {
  const market = await readFile(path.join(SERVER_SRC, "geoMarket.mjs"), "utf8");
  const declared = /const LIVE_STATES = Object\.freeze\(\[([^\]]+)\]\)/.exec(market)?.[1];
  assert.ok(declared, "geoMarket.mjs declares LIVE_STATES; the scan did not find it");
  // Either form is read: a spread of the index's own set (one source) and quoted states.
  const live = [
    ...(/\.\.\.GEO_ORDER_ARTICLE_LIVE_STATES\b/.test(declared) ? GEO_ORDER_ARTICLE_LIVE_STATES : []),
    ...[...declared.matchAll(/"([a-z]+)"/g)].map((match) => match[1]),
  ];
  assert.ok(live.length >= 8, `read ${live.length} live states`);
  const onlyInCode = live.filter((state) => !GEO_ORDER_ARTICLE_LIVE_STATES.includes(state)).sort();
  const onlyInIndex = GEO_ORDER_ARTICLE_LIVE_STATES.filter((state) => !live.includes(state)).sort();
  // C-22 (E7): a `problem` order holds its article for the planner but not in the unique index, so it can be resolved by a new
  // placement. That difference is now stated in one place (LIVE_STATES spreads the index set and adds `problem`); anything wider,
  // or a second literal copy of the set, fails.
  assert.deepEqual({ onlyInCode, onlyInIndex }, { onlyInCode: ["problem"], onlyInIndex: [] });
  assert.match(declared, /\.\.\.GEO_ORDER_ARTICLE_LIVE_STATES\b/, "LIVE_STATES derives from the index's set instead of copying it");
});

test("E7-SM-SEAL the effective seal: a confirmatory use seals every outcome column until its plan is frozen, nothing after; another use keeps only a dated seal still ahead (exhaustive, 4 uses × 3 × 2 × 3)", () => {
  const now = Date.parse("2026-06-01T00:00:00Z");
  const past = "2026-05-01T00:00:00Z"; const future = "2026-07-01T00:00:00Z";
  const outcomeColumns = ["death", "mace"];
  let cases = 0;
  for (const intendedUse of VCR_INTENDED_USES) for (const frozen of [null, past, future]) for (const stored of [[], ["death", "age"]]) for (const until of [null, past, future]) {
    cases += 1;
    const { sealed } = vcrEffectiveSeal({ study: { intendedUse, outcomeSeal: frozen ? { planFrozenAt: frozen } : {} },
      snapshot: { sealedFields: stored, sealedUntil: until }, outcomeColumns, now });
    const required = VCR_SEALED_USES.includes(intendedUse);
    if (required && frozen !== past) for (const column of [...outcomeColumns, ...stored]) assert.ok(sealed.has(column), `${intendedUse}/${frozen}: ${column} open before the freeze`);
    if (required && frozen === past) assert.equal(sealed.size, 0, `${intendedUse}: sealed after the freeze`);
    if (!required) {
      for (const column of sealed) assert.ok(stored.includes(column), "a non-confirmatory use seals nothing it did not store");
      if (until !== future) assert.equal(sealed.size, 0, "a seal whose date passed, or that had none, does not outlive its use");
    }
  }
  assert.equal(cases, VCR_INTENDED_USES.length * 18);
  assert.ok(VCR_SEALED_USES.length >= 1 && VCR_SEALED_USES.every((use) => VCR_INTENDED_USES.includes(use)), "the sealed uses are intended uses");
});
