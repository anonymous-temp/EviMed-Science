// A late model call is attributed to the run that was the session's active run when it was booked, or to none (C-04, C-20): never to a
// run that began after it, never across a run that had already ended.
import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import { LATE_ATTRIBUTION_LEAD_MS, createLateUsageAttribution, lateAttributionIntervals } from "../src/lateUsageAttribution.mjs";

const T0 = Date.parse("2026-12-11T00:00:00.000Z");
const iso = (/** @type {number} */ ms) => new Date(T0 + ms).toISOString();

/** The specification, pointwise: the latest-started living run; failing that, a run starting within the lead; failing that, nobody. */
function activeAt(t, runs) {
  const living = runs.filter((run) => run.start <= t && t < run.end).sort((a, b) => b.start - a.start || (b.id > a.id ? 1 : -1));
  if (living.length) return living[0].id;
  const starting = runs.filter((run) => run.start - LATE_ATTRIBUTION_LEAD_MS <= t && t < run.start).sort((a, b) => a.start - b.start || (a.id > b.id ? 1 : -1));
  return starting[0]?.id ?? null;
}

test("C-04 C-20 for any interleaving of runs on one session, every usage row lands on the run active at its time or on none (fast-check)", () => {
  let rows = 0;
  fc.assert(fc.property(
    fc.array(fc.record({ start: fc.integer({ min: 0, max: 100_000 }), length: fc.integer({ min: 1, max: 60_000 }), running: fc.boolean() }), { minLength: 1, maxLength: 4 }),
    fc.array(fc.integer({ min: -5_000, max: 200_000 }), { minLength: 1, maxLength: 30 }),
    (shapes, times) => {
      const runs = shapes.map((shape, index) => ({ id: `run_${index}`, start: shape.start, end: shape.running ? Infinity : shape.start + shape.length }));
      const ledger = runs.map((run) => ({ id: run.id, startedAt: iso(run.start), finishedAt: Number.isFinite(run.end) ? iso(run.end) : null }));
      const intervals = new Map(ledger.map((run) => [run.id, lateAttributionIntervals(run, ledger)]));
      for (const t of times) {
        rows += 1;
        const at = T0 + t;
        // The SQL predicate each interval becomes: created_at >= since AND (until IS NULL OR created_at < until).
        const owners = ledger.filter((run) => intervals.get(run.id).some((w) => at >= w.since && at < w.until)).map((run) => run.id);
        assert.ok(owners.length <= 1, `a row at ${t} would be attributed to ${owners.join(", ")}`);
        const owner = owners[0] ?? null;
        assert.equal(owner, activeAt(t, runs), `a row at ${t} lands on the run active then, or on none`);
        if (owner) {
          const run = /** @type {any} */ (runs.find((item) => item.id === owner));
          assert.ok(t >= run.start - LATE_ATTRIBUTION_LEAD_MS && t < run.end, "never outside its run's lifetime and lead");
        }
        // A row after every run of the session ended is nobody's: no spend of an ended turn reaches a later run.
        if (runs.every((run) => t >= run.end)) assert.equal(owner, null);
      }
    },
  ), { numRuns: 200 });
  assert.ok(rows >= 200, "rows were generated");
});

test("C-04 the sweep passes each run's interval to the ledger, so a later run never takes a turn's spend booked after an earlier run ended", async () => {
  const calls = /** @type {any[]} */ ([]);
  const runs = [
    { id: "run_a", sessionId: "s", status: "failed", startedAt: iso(0), finishedAt: iso(60_000) },
    { id: "run_b", sessionId: "s", status: "running", startedAt: iso(120_000), finishedAt: null },
  ];
  const attribute = createLateUsageAttribution({
    usageLedger: { attributeSession: async (input) => { calls.push(input); return 0; } },
    agentRuns: { childSessionsOf: async () => [], list: async () => runs },
  });
  await attribute({ userId: "u", id: "p" }, runs[0]);
  await attribute({ userId: "u", id: "p" }, runs[1]);
  assert.equal(calls[0].until.toISOString(), iso(60_000), "an ended run's interval stops at its end");
  assert.equal(calls.length, 2, "one interval each");
  assert.equal(calls[0].ended, true);
  assert.equal(calls[1].since.toISOString(), iso(120_000 - LATE_ATTRIBUTION_LEAD_MS), "the next run starts at its own start, less the lead");
  assert.equal(calls[1].until, undefined, "a running run with nothing after it has no upper bound yet");
  assert.ok(calls[1].since.getTime() > calls[0].until.getTime(), "the gap between them is nobody's");
});
