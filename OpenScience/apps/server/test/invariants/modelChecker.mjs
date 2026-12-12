// A small explicit-state model checker for the invariant proofs in this directory.
//
// A model is a set of processes, each a list of atomic steps. One step is one thing the code does that another
// process can interleave around: one SQL statement, one awaited call, one critical section held under a lock the
// model names. Each step carries the source line it stands for, so a counterexample trace reads as the code.
//
// `explore` walks every interleaving breadth-first from the initial state and checks the invariant in every
// reachable state (and, optionally, a final-state property in every state where no step is enabled). The state
// space is bounded by the model itself (finite processes, finite steps); `maxStates` is a guard, and reaching it
// fails the proof rather than passing it.

/**
 * @typedef {{ label: string, source: string, enabled?: (state: any, pid: number) => boolean, apply: (state: any, pid: number) => any }} Step
 * @typedef {{ name: string, steps: Step[] }} Process
 */

/** Stable key for a state: JSON with sorted object keys. @param {any} value @returns {string} */
export function stateKey(value) {
  return JSON.stringify(value, (_key, item) => (item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]))
    : item));
}

/**
 * @param {{
 *   initial: any,
 *   processes: Process[],
 *   invariant: (state: any) => string | null,
 *   final?: (state: any) => string | null,
 *   maxStates?: number,
 * }} model
 * @returns {{ ok: boolean, states: number, finals: number, violation: string | null, trace: string[] }}
 */
export function explore({ initial, processes, invariant, final = () => null, maxStates = 200_000 }) {
  const start = { data: structuredClone(initial), pc: processes.map(() => 0) };
  const seen = new Map([[stateKey(start), null]]);
  /** @type {Array<{ node: any, key: string }>} */
  const queue = [{ node: start, key: stateKey(start) }];
  let finals = 0;
  /** @param {string} key */
  const traceTo = (key) => {
    const steps = [];
    let cursor = seen.get(key);
    while (cursor) { steps.unshift(cursor.label); cursor = seen.get(cursor.parent); }
    return steps;
  };
  const initialViolation = invariant(start.data);
  if (initialViolation) return { ok: false, states: 1, finals: 0, violation: initialViolation, trace: [] };
  while (queue.length) {
    const { node, key } = /** @type {{ node: any, key: string }} */ (queue.shift());
    let moved = false;
    processes.forEach((process, pid) => {
      const step = process.steps[node.pc[pid]];
      if (!step || (step.enabled && !step.enabled(node.data, pid))) return;
      moved = true;
      const data = step.apply(structuredClone(node.data), pid);
      const pc = node.pc.slice();
      pc[pid] = data?.__jump?.[pid] ?? pc[pid] + 1;
      if (data?.__jump) delete data.__jump;
      const next = { data, pc };
      const nextKey = stateKey(next);
      if (seen.has(nextKey)) return;
      seen.set(nextKey, { parent: key, label: `${process.name}: ${step.label} (${step.source})` });
      if (seen.size > maxStates) throw new Error(`model exceeded ${maxStates} states; the bound is part of the proof`);
      const violation = invariant(data);
      if (violation) throw Object.assign(new Error(violation), { trace: traceTo(nextKey), states: seen.size });
      queue.push({ node: next, key: nextKey });
    });
    if (!moved) {
      finals += 1;
      const violation = final(node.data);
      if (violation) throw Object.assign(new Error(violation), { trace: traceTo(key), states: seen.size });
    }
  }
  return { ok: true, states: seen.size, finals, violation: null, trace: [] };
}

/** `explore`, with a violation returned instead of thrown. @param {Parameters<typeof explore>[0]} model */
export function check(model) {
  try {
    return explore(model);
  } catch (error) {
    const failure = /** @type {any} */ (error);
    if (!failure.trace) throw error;
    return { ok: false, states: failure.states, finals: 0, violation: failure.message, trace: failure.trace };
  }
}

/** A step that runs only while the named in-process lock (a `withProjectStorageMutation` chain, a flock, an advisory
 *  lock) is free, and holds it for exactly this step: the critical section is the step. */
export function lockedStep(/** @type {string} */ lock, /** @type {Step} */ step) {
  return {
    ...step,
    enabled: (state, pid) => (state.locks?.[lock] == null || state.locks[lock] === pid) && (step.enabled ? step.enabled(state, pid) : true),
  };
}

/** Seeded generator (mulberry32), so a failing schedule can be replayed by its seed. @param {number} seed */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
