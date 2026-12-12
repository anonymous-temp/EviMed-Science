// F-SRV2-3 (2026-12-11): "Runtime personal skill mount could not be inspected" — the old proof looked fifty times, 100 ms apart (five
// seconds), so a container that `docker run` made visible after six failed a new account's start. The proof is a deadline, the looks back
// off and never shorten, an exited container is told from a slow one, and the verdict on the mount is the caller's.
import assert from "node:assert/strict";
import { test } from "node:test";
import { MountProofUnavailable, proveMount } from "../src/runtimeMountProof.mjs";

/** A small deterministic PRNG (mulberry32): a failing case is replayed from its seed. @param {number} seed */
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

/** A fake clock: `inspect` sees the container only from `visibleAt`, the container exits at `exitsAt` (Infinity: never). */
function world({ visibleAt, exitsAt = Infinity }) {
  let time = 0;
  return {
    elapsed: () => time,
    options: {
      now: () => time,
      sleep: async (/** @type {number} */ ms) => { time += ms; },
      inspect: () => { time += 3; return time >= visibleAt ? { ok: true } : null; },
      exited: () => time >= exitsAt,
    },
  };
}

test("F-SRV2-3 pinned: a container visible after six seconds is proved (the old fifty looks gave up after five)", async () => {
  const w = world({ visibleAt: 6_000 });
  const done = await proveMount({ ...w.options, verify: () => {}, deadlineMs: 30_000 });
  assert.ok(done.looks > 1);
  assert.ok(w.elapsed() >= 6_000 && w.elapsed() < 8_000);
});

test("F-SRV2-3 property: the proof ends in a verdict, an exit or a time-out within the deadline plus one look, and its waits never shrink", async () => {
  for (let seed = 1; seed <= 300; seed += 1) {
    const next = prng(seed);
    const deadlineMs = 1_000 + Math.floor(next() * 60_000);
    const visibleAt = next() < 0.3 ? Infinity : Math.floor(next() * deadlineMs * 1.5);
    const exitsAt = next() < 0.3 ? Math.floor(next() * deadlineMs * 1.5) : Infinity;
    const w = world({ visibleAt, exitsAt });
    /** @type {any} */ let outcome;
    try {
      outcome = await proveMount({ ...w.options, verify: () => {}, deadlineMs });
    } catch (error) {
      assert.ok(error instanceof MountProofUnavailable, `seed ${seed}: only the proof's own failures`);
      outcome = { failed: error.reason };
    }
    assert.ok(w.elapsed() <= deadlineMs + 1_000 + 10, `seed ${seed}: bounded by the deadline plus one wait (${w.elapsed()} of ${deadlineMs})`);
    if (outcome.failed === "timeout") assert.ok(w.elapsed() >= deadlineMs, `seed ${seed}: not given up on early`);
    if (outcome.failed === "exited") assert.ok(exitsAt !== Infinity, `seed ${seed}`);
    if (outcome.waits) for (let at = 1; at < outcome.waits.length; at += 1) assert.ok(outcome.waits[at] >= outcome.waits[at - 1] && outcome.waits[at] <= 1_000, `seed ${seed}: waits`);
    if (visibleAt <= Math.min(deadlineMs, exitsAt) - 1_001) assert.ok(outcome.looks >= 1, `seed ${seed}: a container visible in time is proved`);
  }
});

test("F-SRV2-3: a mount that is not the expected one is the verdict of verify, not a failure to inspect", async () => {
  const w = world({ visibleAt: 0 });
  await assert.rejects(proveMount({ ...w.options, deadlineMs: 5_000, verify: () => { throw Object.assign(new Error("mismatch"), { code: "runtime_start_failed" }); } }),
    (/** @type {any} */ error) => error.code === "runtime_start_failed" && !(error instanceof MountProofUnavailable));
});
