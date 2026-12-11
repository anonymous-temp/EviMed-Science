/**
 * Liveness helpers (owner principle, 2026-12-10: every wait has a time-out, every retry a bound and a growing interval).
 *
 * `withDeadline` bounds one await on another service; `retryWithBackoff` bounds a retry. Neither hides an error: a deadline is a
 * `DeadlineError` with a stable code the caller turns into its own named failure, and a spent retry budget rethrows the last error.
 */

export class DeadlineError extends Error {
  /** @param {string} code @param {number} ms */
  constructor(code, ms) {
    super(`${code}: no answer within ${ms} ms`);
    this.name = "DeadlineError";
    this.code = code;
    this.deadlineMs = ms;
  }
}

/**
 * Settles with `work`'s own outcome, or rejects with a `DeadlineError` once `ms` have passed. A function `work` is handed an
 * `AbortSignal` that fires at the deadline, so a request that supports it is cancelled rather than left running; a promise is
 * simply no longer waited for (it keeps running, and its late result or error is ignored).
 * @template T
 * @param {Promise<T> | ((signal: AbortSignal) => Promise<T>)} work
 * @param {number} ms the deadline; not a positive finite number is a programming error
 * @param {string} [code] the code of the `DeadlineError`
 * @returns {Promise<T>}
 */
export function withDeadline(work, ms, code = "deadline_exceeded") {
  if (!Number.isFinite(ms) || ms <= 0) throw new RangeError("A deadline is a positive number of milliseconds.");
  const controller = new AbortController();
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const expired = new Promise((_resolve, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new DeadlineError(code, ms)); }, ms);
    timer.unref?.();
  });
  const running = typeof work === "function" ? Promise.resolve().then(() => work(controller.signal)) : work;
  // A late rejection of the abandoned work is not an unhandled one.
  running.catch(() => {});
  return /** @type {Promise<T>} */ (Promise.race([running, expired])).finally(() => clearTimeout(timer));
}

/**
 * The pauses between attempts: `baseMs`, doubling, never above `maxMs`.
 * @param {number} attempts total attempts (so `attempts - 1` pauses)
 * @param {{ baseMs?: number, maxMs?: number }} [options]
 * @returns {number[]}
 */
export function backoffSchedule(attempts, { baseMs = 500, maxMs = 8_000 } = {}) {
  return Array.from({ length: Math.max(0, attempts - 1) }, (_, index) => Math.min(maxMs, baseMs * 2 ** index));
}

/**
 * Runs `attempt` up to `attempts` times with growing pauses between failures the caller calls retryable. The last error is
 * rethrown unchanged; a non-retryable one is rethrown at once.
 * @template T
 * @param {(attempt: number) => Promise<T>} attempt
 * @param {{ attempts?: number, baseMs?: number, maxMs?: number, retryable?: (error: unknown) => boolean, sleep?: (ms: number) => Promise<void> }} [options]
 * @returns {Promise<T>}
 */
export async function retryWithBackoff(attempt, { attempts = 3, baseMs = 500, maxMs = 8_000, retryable = () => true, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  const pauses = backoffSchedule(attempts, { baseMs, maxMs });
  for (let index = 0; ; index += 1) {
    try {
      return await attempt(index);
    } catch (error) {
      if (index >= pauses.length || !retryable(error)) throw error;
      await sleep(pauses[index]);
    }
  }
}
