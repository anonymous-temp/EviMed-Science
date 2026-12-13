import assert from "node:assert/strict";
import test from "node:test";
import { NOT_CONNECTED, neverConnected, sendUnlessNeverConnected } from "../connectRetry.mjs";

const failure = (/** @type {string} */ code) => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(code), { code }) });
const noSleep = async () => {};

test("counterexample of 2026-12-13: a connect timeout before the dispatch is sent again, and the answer arrives", async () => {
  let calls = 0;
  const answer = await sendUnlessNeverConnected(async () => {
    calls += 1;
    if (calls <= 2) throw failure("UND_ERR_CONNECT_TIMEOUT");
    return { status: 202 };
  }, { sleep: noSleep });
  assert.deepEqual(answer, { status: 202 });
  assert.equal(calls, 3);
});

test("control: a connection that opened and broke is not repeated, and neither is an HTTP status", async () => {
  for (const code of ["UND_ERR_SOCKET", "ECONNRESET", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]) {
    let calls = 0;
    await assert.rejects(sendUnlessNeverConnected(async () => { calls += 1; throw failure(code); }, { sleep: noSleep }),
      (/** @type {any} */ error) => error.cause.code === code);
    assert.equal(calls, 1, `${code} is sent once`);
  }
  let calls = 0;
  assert.deepEqual(await sendUnlessNeverConnected(async () => { calls += 1; return { status: 503 }; }, { sleep: noSleep }), { status: 503 });
  assert.equal(calls, 1);
});

test("property: over every not-connected code and attempt budget, at most `attempts` sends, then the last error", async () => {
  for (const code of NOT_CONNECTED) {
    assert.ok(neverConnected(failure(code)));
    for (let attempts = 1; attempts <= 5; attempts += 1) {
      let calls = 0;
      const waits = [];
      await assert.rejects(sendUnlessNeverConnected(async () => { calls += 1; throw failure(code); },
        { attempts, delayMs: 10, sleep: async ms => { waits.push(ms); } }));
      assert.equal(calls, attempts, `${code} attempts=${attempts}`);
      assert.deepEqual(waits, Array.from({ length: attempts - 1 }, (_, i) => 10 * (i + 1)), "waits grow and stop with the budget");
    }
  }
  assert.ok(!neverConnected(new Error("plain")));
  assert.ok(!neverConnected(undefined));
  await assert.rejects(sendUnlessNeverConnected(async () => 1, { attempts: 0 }), RangeError);
});
