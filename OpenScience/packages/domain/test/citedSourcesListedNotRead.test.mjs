// D3-10 / D4-2 (2026-12-11): a source whose only record is a search hit nobody read counted as "recorded". It is now
// labelled "listed, not read" — a label on the citation, never a verdict: the audit's status is unchanged by it.
import assert from "node:assert/strict";
import test from "node:test";

import { auditCitedSources, listedNotReadCitationMessage } from "../src/citedSources.mjs";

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
const SNAPSHOT = JSON.stringify({ sources: [{ url: "https://example.org/own-list-only" }] });
const STATUSES = ["queued", "stale", "ready"];

test("D3-10 original case: a publisher page a search listed (status queued) and nothing read is 'listed, not read'", () => {
  const audit = auditCitedSources({
    reports: [{ path: "report.md", text: "Pricing is at https://shop.example.com/page/1 today." }],
    snapshotText: SNAPSHOT,
    retrieved: [{ sourceId: "https://shop.example.com/page/1", url: "https://shop.example.com/page/1", tool: "web_search", status: "queued" }],
  });
  assert.equal(audit.status, "ok");
  assert.deepEqual(audit.listedNotRead.map((entry) => entry.url), ["https://shop.example.com/page/1"]);
  assert.deepEqual(audit.unrecorded, []);
  assert.match(listedNotReadCitationMessage(audit.listedNotRead[0]), /listed but no tool of this run read/);
});

test("D3-10 property: each cited link lands in exactly one bucket, and 'listed, not read' needs every row of it to be unread", () => {
  const next = prng(1210);
  for (let index = 0; index < 300; index += 1) {
    const urls = Array.from({ length: 1 + Math.floor(next() * 6) }, (_, k) => `https://site${k}.example.org/p/${Math.floor(next() * 1000)}`);
    const rows = [];
    /** @type {Map<string, string[]>} */
    const statusesOf = new Map();
    for (const url of urls) {
      if (next() < 0.2) continue; // no platform row for it: not recorded by the platform
      const copies = 1 + Math.floor(next() * 3);
      for (let copy = 0; copy < copies; copy += 1) {
        const status = STATUSES[Math.floor(next() * STATUSES.length)];
        rows.push({ sourceId: copy ? `${url}#${copy}` : url, url, tool: copy % 2 ? "web_read" : "web_search", status });
        statusesOf.set(url, [...(statusesOf.get(url) ?? []), status]);
      }
    }
    const audit = auditCitedSources({ reports: [{ path: "r.md", text: urls.map((url) => `See ${url} for details.`).join("\n") }], snapshotText: SNAPSHOT, retrieved: rows });
    const bucket = (/** @type {{ url: string }[]} */ list) => new Set(list.map((entry) => entry.url));
    const listed = bucket(audit.listedNotRead);
    const unrecorded = bucket(audit.unrecorded);
    for (const url of new Set(urls)) {
      const statuses = statusesOf.get(url);
      const mustBeListed = Boolean(statuses) && /** @type {string[]} */ (statuses).every((status) => status !== "ready");
      assert.equal(listed.has(url), mustBeListed, `case ${index}: ${url} ${JSON.stringify(statuses)}`);
      assert.equal(unrecorded.has(url), !statuses, `case ${index}: ${url}`);
      assert.ok(!(listed.has(url) && unrecorded.has(url)));
    }
    assert.equal(audit.status, unrecorded.size ? "unrecorded" : "ok", `case ${index}: the label never changes the verdict`);
  }
});

test("D3-10: a row that says nothing about being read (an older snapshot) is not called unread, and a preserved path is a read", () => {
  const audit = auditCitedSources({
    reports: [{ path: "r.md", text: "https://a.example.org/x and https://b.example.org/y" }],
    snapshotText: SNAPSHOT,
    retrieved: [{ sourceId: "a", url: "https://a.example.org/x", tool: "web_search" }, { sourceId: "b", url: "https://b.example.org/y", tool: "web_search", status: "queued", artifactPath: ".evimed-sources/b.md" }],
  });
  assert.deepEqual(audit.listedNotRead, []);
});
