import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { createEvidencePublicRoutes } from "../src/evidencePublicRoutes.mjs";
import { HttpError } from "../src/security.mjs";

test("the business switch relaxes public read frequency without admitting writes or missing pages", async (t) => {
  let limited = 0;
  const routes = createEvidencePublicRoutes({
    config: { evidencePublicWebEnabled: true, evidencePublicIndexable: false, businessRateLimitsEnabled: false, publicUrl: "https://example.test" },
    database: { query: async () => { throw new Error("unexpected database access"); } },
    limiter: () => { limited += 1; throw new HttpError(429, "rate_limited", "limited"); },
  });
  const server = createServer((req, res) => { void routes(req, res).then(handled => { if (!handled) res.writeHead(404).end(); }).catch(() => res.writeHead(500).end()); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(`${base}/evidence/about`)).status, 200);
  assert.equal((await fetch(`${base}/evidence/about`, { method: "HEAD" })).status, 200);
  assert.equal((await fetch(`${base}/evidence/about`, { method: "POST" })).status, 405);
  assert.equal((await fetch(`${base}/evidence/no-such-page`)).status, 404);
  assert.equal(limited, 0);
});
