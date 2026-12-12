/**
 * The rest of an idle pipeline stage (2026-12-11, the frontier database load audit).
 *
 * A stage that polls the database for work answers 0 most of the time; with a round every few seconds six such polls held two of the
 * host's four CPUs all day. A stage that answered 0 rests for `recheckMs` and is asked again after it: the liveness bound is the rest —
 * work that became owed during it waits at most that long. A stage that had work, or that failed, is never rested and goes round again
 * at the next round.
 */
export class FrontierStageRest {
  /** @param {number} recheckMs 0 turns the rest off */
  constructor(recheckMs) {
    this.recheckMs = Math.max(0, Number(recheckMs) || 0);
    /** @type {Map<string, number>} */
    this.restingUntil = new Map();
  }

  /** Whether the stage is resting at `nowMs`. @param {string} name @param {number} nowMs */
  resting(name, nowMs) {
    return (this.restingUntil.get(name) ?? 0) > nowMs;
  }

  /**
   * Record what a run of the stage answered: exactly 0 starts the rest, anything else (work, or no answer after a failure) ends it.
   * @param {string} name @param {number} nowMs @param {unknown} answer
   */
  settle(name, nowMs, answer) {
    if (answer === 0 && this.recheckMs > 0) this.restingUntil.set(name, nowMs + this.recheckMs);
    else this.restingUntil.delete(name);
  }
}
