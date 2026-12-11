// R-CLASS CL-54: a run's terminal status comes from the kernel's structured ending, never from a word inside a free-text error
// message. Seeded generator loop; the original cases are pinned.
import assert from "node:assert/strict";
import test from "node:test";
import { terminalFromMessages } from "../src/agentRuns.mjs";

/** @param {number} seed */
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
const WORDS = ["upstream request aborted: context length exceeded", "Cancelled by rate limiter, retry later", "abort", "cancel", "canceled", "operation was aborted due to timeout", "ok", "tool failed", "上游请求被中止"];
const end = (/** @type {any} */ error) => terminalFromMessages([{ info: { error } }]);

test("CL-54 original cases: a provider failure that says aborted or cancelled is a failure, not a user's stop", () => {
  for (const message of ["upstream request aborted: context length exceeded", "Cancelled by rate limiter, retry later"]) {
    const verdict = end({ name: "error", code: "runtime_session_error", subCode: null, message, stack: message });
    assert.deepEqual([verdict.status, verdict.errorCode], ["failed", "runtime_session_error"]);
  }
  assert.deepEqual([end({ name: "aborted", code: "runtime_canceled", subCode: null }).status, end({ name: "aborted", code: "runtime_canceled" }).errorCode], ["canceled", "runtime_canceled"]);
});

test("CL-54 property: the verdict depends on the error's code and name only, whatever words its free text holds", () => {
  const next = prng(54);
  for (let index = 0; index < 400; index += 1) {
    const stopped = next() < 0.4;
    const text = () => WORDS[Math.floor(next() * WORDS.length)];
    const error = {
      name: stopped ? "aborted" : "error",
      code: stopped ? "runtime_canceled" : next() < 0.2 ? "runtime_spend_limit_reached" : "runtime_session_error",
      subCode: next() < 0.3 ? "model_max_tokens" : null,
      message: text(), stack: text(), detail: { reason: text() },
    };
    const verdict = end(error);
    if (stopped) assert.equal(verdict.status, "canceled", JSON.stringify(error));
    else assert.equal(verdict.status, "failed", JSON.stringify(error));
  }
  assert.equal(terminalFromMessages([{ info: {} }, { info: { error: null } }]).status, "succeeded");
});
