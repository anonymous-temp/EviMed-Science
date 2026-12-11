/**
 * One exclusive section per key, in this process, with a bound on the wait (E2 no-deadlock 3, 2026-12-11).
 *
 * Hidden knowledge: three modules kept their own promise-chain mutex per key - a GEO project's pass (`geoOrchestrator`), a study's
 * pass (`vcrOrchestrator`) and the file store's state writes (`store.mjs`) - and none had a bound. One holder that awaited
 * something that never answered (an engine call, a row lock with no `lock_timeout`) queued every later operation on that key for the
 * life of the process, and nothing said so. Here a waiter either runs or is refused within `timeoutMs`, named
 * (`keyed_mutex_timeout`), counted, and the queue depth is a gauge.
 *
 * The holder is never interrupted: refusing a waiter is the bound, not cancelling work already under way (which may be halfway
 * through a write). A refused waiter's turn is skipped, so the next waiter waits only for the holder.
 *
 * Exclusion is per process. Two control planes do not exclude each other here; they rely on the database for that, as before.
 *
 * @module keyedMutex
 */

import { HttpError } from "./security.mjs";

/** name -> counters, shared by every mutex of that name for `/metrics`. @type {Map<string, { rejected: number, waiting: number, held: number }>} */
const registry = new Map();

/** @param {string} name */
function countersOf(name) {
  let counters = registry.get(name);
  if (!counters) {
    counters = { rejected: 0, waiting: 0, held: 0 };
    registry.set(name, counters);
  }
  return counters;
}

/**
 * A keyed mutex. `run(key, work)` runs `work` once every earlier holder of `key` has finished, or rejects with
 * `keyed_mutex_timeout` if that takes longer than the bound.
 * @param {{ name: string, timeoutMs: number }} options
 */
export function keyedMutex({ name, timeoutMs }) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new TypeError(`keyedMutex ${name}: timeoutMs must be a positive integer.`);
  const counters = countersOf(name);
  /** key -> the tail of the chain (settles when the last admitted holder is done). @type {Map<string, Promise<void>>} */
  const tails = new Map();
  return {
    name,
    timeoutMs,
    /** How many keys have a holder or a waiter now. */
    get size() { return tails.size; },
    /**
     * @template T @param {string} key @param {() => Promise<T> | T} work @returns {Promise<T>}
     */
    async run(key, work) {
      const previous = tails.get(key) ?? Promise.resolve();
      /** @type {() => void} */
      let release = () => {};
      const mine = new Promise((resolve) => { release = () => resolve(undefined); });
      // The chain advances when this turn is over, whether it ran, failed or was refused.
      const tail = previous.then(() => mine);
      tails.set(key, tail);
      counters.waiting += 1;
      /** @type {ReturnType<typeof setTimeout> | null} */
      let timer = null;
      const admitted = await Promise.race([
        previous.then(() => true),
        new Promise((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); timer.unref?.(); }),
      ]);
      if (timer) clearTimeout(timer);
      counters.waiting -= 1;
      if (!admitted) {
        counters.rejected += 1;
        // Refused, but still in line: the next waiter must not start before the holder ahead of this one is done, so this turn
        // ends only when that holder's does.
        void previous.then(release);
        if (tails.get(key) === tail) void tail.then(() => { if (tails.get(key) === tail) tails.delete(key); });
        throw new HttpError(503, "keyed_mutex_timeout", `The ${name} operation for this item waited too long for the one before it.`);
      }
      counters.held += 1;
      try {
        return await work();
      } finally {
        counters.held -= 1;
        release();
        if (tails.get(key) === tail) tails.delete(key);
      }
    },
  };
}

/** The keyed mutexes' figures for `/metrics`: refused waiters (a counter) and the waiters now queued (a gauge), by name. */
export function keyedMutexMetricFamilies() {
  const names = [...registry.keys()].sort();
  return [
    { name: "open_science_keyed_mutex_rejected_total", help: "Waiters refused because the exclusive section they queued for was held past the bound (OPEN_SCIENCE_KEYED_MUTEX_WAIT_MS), by mutex.",
      type: "counter", series: names.map((name) => ({ labels: { mutex: name }, value: countersOf(name).rejected })) },
    { name: "open_science_keyed_mutex_waiting", help: "Waiters queued now for an exclusive section, by mutex.",
      type: "gauge", series: names.map((name) => ({ labels: { mutex: name }, value: countersOf(name).waiting })) },
  ];
}
