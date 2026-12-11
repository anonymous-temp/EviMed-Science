// R-PERF B1 / F-DOMAIN → server: the independent review runs in the background and is usually still going when the run finishes.
// A run's finishing notices must never read as "no findings" because the review has not landed (no vacuous truth), and a review that
// lands later is announced to the run.
import assert from "node:assert/strict";
import test from "node:test";
import { ReviewService } from "../src/reviewService.mjs";

/** @param {Record<string, any>[]} rows */
const serviceWith = (rows, extra = {}) => new ReviewService(/** @type {any} */ ({
  config: { reviewEnabled: true }, store: {}, ...extra,
  database: { query: async () => ({ rows }) },
}));

const row = (/** @type {string} */ id, /** @type {string} */ status) => ({ id: `rev-${id}`, deliverable_id: id, status, user_id: "u", project_id: "p", run_id: "r" });

test("B1 a review that has not finished is said to be unavailable, never read as clean", async () => {
  const notices = await serviceWith([row("d1", "running"), row("d2", "queued"), row("d3", "failed")]).reviewNoticesForRun("u", "p", "r");
  assert.deepEqual(notices.map((notice) => notice.code), ["review_unavailable", "review_unavailable", "review_unavailable"]);
  assert.match(notices[0].text, /还没有出结果/);
  assert.match(notices[2].text, /没有完成/);
  assert.ok(notices.every((notice) => !/没有发现需要处理的问题/.test(notice.text)), "an unfinished review is never a clean bill");
});

test("B1 a run with no review at all has no review notice", async () => {
  assert.deepEqual(await serviceWith([]).reviewNoticesForRun("u", "p", "r"), []);
});
