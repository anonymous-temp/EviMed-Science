/**
 * The circuit breaker in front of the in-house parsing API (2026-12-11).
 *
 * The API rejected this deployment's credential (`auth: rejected`), and every file of every upload still went to it first, was refused
 * and was then read locally: one wasted request, one 401 in the service's log and an added round trip per file, for as long as the
 * credential stayed wrong. When the service answers that the credential, its scope, its route or its quota is refused, nothing about
 * the next file will be different, so the next files are not sent: they are read locally at once (or end as the same named failure for a
 * format only the service reads). The breaker is half-open after a window, and one file is the probe; the window doubles on each failed
 * probe up to `maxMs`, so the service is looked at again at least that often (liveness) and a fixed credential is noticed within it.
 * A failure that is not a refusal (a time-out, a 5xx, a rate limit) never opens it: the service is answering, and retries already
 * bound those.
 */

/** The failures that mean the service will refuse the next file for the same reason. */
export const PARSER_BREAKER_CODES = Object.freeze(["source_parser_auth_failed", "source_parser_scope_denied", "source_parser_route_missing", "source_parser_quota_exhausted"]);

export class ParserBreaker {
  /** @param {{ openMs?: number, maxMs?: number, probeLeaseMs?: number }} [options] `probeLeaseMs`: how long a probe in flight excludes another (a probe that never reports must not hold the breaker shut) */
  constructor({ openMs = 300_000, maxMs = 3_600_000, probeLeaseMs = 330_000 } = {}) {
    this.openMs = openMs;
    this.maxMs = Math.max(openMs, maxMs);
    this.probeLeaseMs = probeLeaseMs;
    /** @type {{ code: string, message: string, status: number } | null} */
    this.refusal = null;
    this.until = 0;
    this.windowMs = openMs;
    /** When the probe now in flight stops excluding another; 0 when none is. */
    this.probeUntil = 0;
  }

  /**
   * What to do with the next file: `call` (closed), `probe` (half-open: this one asks the service) or `skip` (open: do not ask).
   * @param {number} now @returns {"call" | "probe" | "skip"}
   */
  admit(now) {
    if (!this.refusal) return "call";
    if (now < this.until) return "skip";
    if (this.probeUntil > now) return "skip";
    this.probeUntil = now + this.probeLeaseMs;
    return "probe";
  }

  /** The service answered the file it was asked: the breaker closes. */
  success() {
    this.refusal = null;
    this.until = 0;
    this.probeUntil = 0;
    this.windowMs = this.openMs;
  }

  /**
   * A call the service failed. A refusal (`PARSER_BREAKER_CODES`) opens the breaker — for the window, doubled when the failed call was a
   * probe; any other failure shows the service answering, so the breaker closes.
   * @param {{ code?: string, message?: string, status?: number }} failure @param {number} now @param {boolean} wasProbe
   */
  failure(failure, now, wasProbe) {
    const code = String(failure?.code ?? "");
    if (!PARSER_BREAKER_CODES.includes(code)) { this.success(); return; }
    this.windowMs = wasProbe ? Math.min(this.maxMs, this.windowMs * 2) : this.openMs;
    this.refusal = { code, message: String(failure?.message ?? "The document parser refused the request."), status: Number(failure?.status) || 502 };
    this.until = now + this.windowMs;
    this.probeUntil = 0;
  }

  /** A call that ended with no word from the service (the caller canceled it): a probe is allowed again at once. */
  release() {
    this.probeUntil = 0;
    if (this.refusal) this.until = 0;
  }

  /** @param {number} now */
  state(now) {
    return { open: Boolean(this.refusal), code: this.refusal?.code ?? null, reopensInMs: this.refusal ? Math.max(0, this.until - now) : 0 };
  }
}
