// A request whose connection never opened never reached the server, so sending it again cannot do anything twice.
//
// 2026-12-13, release battery: the dev box's requests to the public production address failed with "fetch failed" about
// one time in twelve (UND_ERR_CONNECT_TIMEOUT: the TCP connection to the front never opened). Two baseline research
// slots ended before any run existed, one finished run lost its release observation, and a delete whose answer was
// lost was retried into a 404. Polls already retried; the account calls, the dispatch and the release observation did not.
//
// Only a failure to connect is repeated. A connection that opened and then broke may have delivered the request: that
// error is the caller's, unchanged, and so is every HTTP status.

/** The error codes that mean the request was never sent: no connection, or no address to connect to. */
export const NOT_CONNECTED = new Set(["UND_ERR_CONNECT_TIMEOUT", "ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH", "EAI_AGAIN", "ENOTFOUND"]);

/** @param {any} error */
export function neverConnected(error) {
  const code = error?.cause?.code ?? error?.code;
  return typeof code === "string" && NOT_CONNECTED.has(code);
}

/**
 * Run `send` until it returns, retrying only when the connection never opened.
 * @template T
 * @param {() => Promise<T>} send makes a fresh request each time (a fresh timeout signal too)
 * @param {{ attempts?: number, delayMs?: number, sleep?: (ms: number) => Promise<void>, onRetry?: (error: unknown, attempt: number) => void }} [options]
 * @returns {Promise<T>}
 */
export async function sendUnlessNeverConnected(send, { attempts = 4, delayMs = 2_000, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), onRetry } = {}) {
  if (!Number.isSafeInteger(attempts) || attempts < 1) throw new RangeError("attempts must be a positive integer");
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await send();
    } catch (error) {
      if (attempt >= attempts || !neverConnected(error)) throw error;
      onRetry?.(error, attempt);
      await sleep(delayMs * attempt);
    }
  }
}
