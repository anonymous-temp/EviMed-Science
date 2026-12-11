/**
 * F-SRV2-1 (frontier database load, 2026-12-11): the polling stages of the pipeline rest when they found nothing owed, and the rest is
 * the liveness bound — work that became owed during it waits at most `recheckMs`; a stage with work or a failure never rests.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { FrontierStageRest } from "../src/frontierStageRest.mjs";

/** A small deterministic PRNG (mulberry32), so a failing case is replayed from its seed. @param {number} seed */
function prng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The stage as `#stage` drives it: asked at `now`, runs unless resting, answers with the next scripted value. */
function poll(/** @type {FrontierStageRest} */ rest, /** @type {number} */ now, /** @type {unknown} */ answer) {
  if (rest.resting("s", now)) return { ran: false };
  rest.settle("s", now, answer);
  return { ran: true };
}

test("F-SRV2-1 pinned: a revive poll that answers 0 every round runs once in a two-minute rest, then again", () => {
  const rest = new FrontierStageRest(120_000);
  let runs = 0;
  for (let t = 0; t < 119_000; t += 4_000) runs += poll(rest, t, 0).ran ? 1 : 0;
  assert.equal(runs, 1, "one look in the rest, not one per round");
  assert.equal(poll(rest, 120_000, 0).ran, true, "looks again when the rest is over");
});

test("F-SRV2-1 property: a stage runs exactly when its last idle answer is older than the rest, and is asked again at once when the rest is over", () => {
  for (let seed = 1; seed <= 300; seed += 1) {
    const next = prng(seed);
    const recheckMs = 1_000 + Math.floor(next() * 600_000);
    const rest = new FrontierStageRest(recheckMs);
    let now = 0;
    let lastIdleAt = /** @type {number | null} */ (null);
    for (let step = 0; step < 200; step += 1) {
      now += Math.floor(next() * recheckMs * 0.8);
      const pick = next();
      const answer = pick < 0.6 ? 0 : pick < 0.85 ? 1 + Math.floor(next() * 5) : undefined;
      const expectRun = lastIdleAt === null || now >= lastIdleAt + recheckMs;
      const { ran } = poll(rest, now, answer);
      assert.equal(ran, expectRun, `seed ${seed} step ${step}`);
      if (ran) {
        lastIdleAt = answer === 0 ? now : null;
      }
    }
  }
});

test("F-SRV2-1 property: with no rest configured every poll runs", () => {
  for (let seed = 1; seed <= 200; seed += 1) {
    const next = prng(seed);
    const rest = new FrontierStageRest(0);
    for (let step = 0; step < 50; step += 1) assert.equal(poll(rest, step * 10, next() < 0.8 ? 0 : 3).ran, true);
  }
});

test("F-SRV2-1 stages are independent: one resting stage does not rest another", () => {
  const rest = new FrontierStageRest(60_000);
  rest.settle("a", 0, 0);
  assert.equal(rest.resting("a", 1_000), true);
  assert.equal(rest.resting("b", 1_000), false);
});

test("F-SRV2-1 the polling stages of a round go through the rest", () => {
  const source = readFileSync(new URL("../src/frontierPipeline.mjs", import.meta.url), "utf8");
  for (const name of ["primary-revive", "primary-reports", "post-pictures", "embed"]) {
    assert.ok(source.includes(`#stage("${name}"`) || source.includes(`#stage(\"${name}\"`), `${name} is a rested stage`);
  }
});
