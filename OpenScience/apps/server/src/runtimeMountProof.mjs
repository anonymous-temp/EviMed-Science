/**
 * Proving what a runtime container mounted, with a time bound and not a count (2026-12-11).
 *
 * The controller used to inspect a just-started container up to 50 times 100 ms apart — five seconds of patience for `docker run`,
 * which under load takes longer to make the container visible, and each look was a blocking call. A new account's runtime start failed
 * with "Runtime personal skill mount could not be inspected" for that. Here the wait is a deadline (a configuration key), the looks
 * back off (100 ms, doubling to one second, never shorter than the last), and a container that has already exited is told apart from
 * one that is merely not visible yet.
 */

/** The reasons a proof did not complete (the verdict on what was mounted is the caller's `verify`, which throws its own error). */
export class MountProofUnavailable extends Error {
  /** @param {"exited" | "timeout"} reason */
  constructor(reason) {
    super(reason === "exited" ? "The runtime container exited before its mount could be inspected." : "The runtime container's mount could not be inspected in time.");
    this.reason = reason;
  }
}

/**
 * @template T
 * @param {{ inspect: () => T | null,
 *   verify: (state: T) => void | Promise<void>,
 *   exited: () => boolean,
 *   deadlineMs: number,
 *   now?: () => number,
 *   sleep?: (ms: number) => Promise<void>,
 *   firstWaitMs?: number, maxWaitMs?: number }} input
 *   `inspect` returns the container's state, or null while it cannot be inspected; `verify` throws when the state is not the expected one
 * @returns {Promise<{ looks: number, waits: number[] }>}
 * @throws {MountProofUnavailable} the container exited, or the deadline passed with no state; whatever `verify` throws, unchanged
 */
export async function proveMount({ inspect, verify, exited, deadlineMs, now = Date.now, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), firstWaitMs = 100, maxWaitMs = 1_000 }) {
  const until = now() + deadlineMs;
  /** @type {number[]} */
  const waits = [];
  let wait = firstWaitMs;
  for (let looks = 1; ; looks += 1) {
    const state = inspect();
    if (state !== null) {
      await verify(state);
      return { looks, waits };
    }
    if (exited()) throw new MountProofUnavailable("exited");
    if (now() >= until) throw new MountProofUnavailable("timeout");
    waits.push(wait);
    await sleep(wait);
    wait = Math.min(maxWaitMs, wait * 2);
  }
}
