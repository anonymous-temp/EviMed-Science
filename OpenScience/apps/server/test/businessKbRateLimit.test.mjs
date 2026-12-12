import assert from "node:assert/strict";
import test from "node:test";
import { createKbSearchService } from "../src/kbSearchService.mjs";

test("knowledge search frequency can be relaxed without relaxing request validation", async () => {
  const index = { search: async () => ({ hits: [] }) };
  const identity = { userId: "u", projectId: "p" };
  const request = { query: "example" };
  const limited = createKbSearchService({ kbSearchEnabled: true }, { index });
  for (let i = 0; i < 120; i++) await limited(identity, request);
  await assert.rejects(limited(identity, request), { code: "kb_search_rate_limited" });
  const relaxed = createKbSearchService({ kbSearchEnabled: true, businessRateLimitsEnabled: false }, { index });
  for (let i = 0; i < 121; i++) await relaxed(identity, request);
  await assert.rejects(relaxed(identity, { query: "" }), { code: "kb_search_query_invalid" });
});
