import assert from "node:assert/strict";
import test from "node:test";
import { Readable } from "node:stream";
import { EvimedEvidenceCardsService, linkCardMarkdownSources, rewriteEvidenceCardAssetUrls } from "../src/evimedEvidenceCardsService.mjs";
import { EvimedSearchService } from "../src/evimedSearchService.mjs";
import { openEvimedSearchReference } from "../src/evimedSessionCredentials.mjs";
import { createEvimedEvidenceCardsRoutes } from "../src/evimedEvidenceCardsRoutes.mjs";

function makeReq(method, url, body, headers = {}) {
  const payload = body === undefined ? "" : JSON.stringify(body);
  const stream = Readable.from(payload ? [Buffer.from(payload)] : []);
  return Object.assign(stream, {
    method,
    url,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
  });
}

function makeRes() {
  const headers = new Map();
  let statusCode = 200;
  /** @type {Buffer[]} */
  const chunks = [];
  return {
    get statusCode() { return statusCode; },
    set statusCode(code) { statusCode = code; },
    setHeader(k, v) { headers.set(String(k).toLowerCase(), v); },
    getHeader(k) { return headers.get(String(k).toLowerCase()); },
    writeHead(code, map = {}) {
      statusCode = code;
      for (const [k, v] of Object.entries(map)) headers.set(String(k).toLowerCase(), v);
    },
    end(data) {
      if (data) chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(String(data)));
    },
    json() { return JSON.parse(Buffer.concat(chunks).toString("utf8")); },
    buffer() { return Buffer.concat(chunks); },
  };
}

test("rewriteEvidenceCardAssetUrls rewrites upstream /api/card/asset URLs to same-origin proxy paths", () => {
  const input = {
    wechat_cover: "http://192.168.20.129:5211/api/card/asset?path=cards%2F123%2Fcover.png",
    xiaohongshu_img: [
      "https://u48781.westx.seetacloud.com:8443/api/card/asset?path=cards/123/xhs-1.jpg",
      "https://cdn.example.com/public.png",
    ],
    markdown: "# 标题",
  };
  const output = rewriteEvidenceCardAssetUrls(input);
  assert.equal(output.wechat_cover, "/api/evimed-evidence-cards/asset?path=cards%2F123%2Fcover.png");
  assert.equal(output.xiaohongshu_img[0], "/api/evimed-evidence-cards/asset?path=cards%2F123%2Fxhs-1.jpg");
  assert.equal(output.xiaohongshu_img[1], "https://cdn.example.com/public.png");
  assert.equal(output.markdown, "# 标题");
});

test("card markdown source links are signed only from returned first-party detail destinations", () => {
  const account = { linkedRecord: (_session, category, row) => {
    const id = category === "drugs" ? row.pdfName || row.name : row.id;
    return { detailRef: id ? `signed:${category}:${id}` : null };
  } };
  const output = linkCardMarkdownSources(account, {}, { code: 200, data: { markdown: [
    "[来源](https://www.evimed.com/details?id=paper-1)",
    "[来源](/guide-details?id=guide-2)",
    "[来源](https://www.evimed.com/drug-details?source=nmpa&name=label.pdf)",
    "[外部](https://www.evimed.com.example.org/details?id=fake)",
    "[其他](https://www.evimed.com/not-detail?id=fake)",
    "[空](https://www.evimed.com/details)",
  ].join(" ") } });
  assert.deepEqual(output.data.sourceLinks, [
    { url: "https://www.evimed.com/details?id=paper-1", searchCategory: "literature", detailRef: "signed:literature:paper-1" },
    { url: "/guide-details?id=guide-2", searchCategory: "guidelines", detailRef: "signed:guidelines:guide-2" },
    { url: "https://www.evimed.com/drug-details?source=nmpa&name=label.pdf", searchCategory: "drugs", detailRef: "signed:drugs:label.pdf" },
  ]);
});

test("markdown destinations produce session-bound readable references", () => {
  const config = { modelGatewaySigningSecret: "synthetic-evidence-card-signing-secret-for-tests" };
  const session = { userId: "reader", binding: "session", expiresAt: Date.now() + 60000 };
  const account = new EvimedSearchService(config, {});
  const output = linkCardMarkdownSources(account, session, { markdown: "[来源](https://www.evimed.com/details?id=paper-1) [来源](/drug-details?source=nmpa&name=label.pdf)" });
  assert.equal(openEvimedSearchReference(config, session, "literature", output.sourceLinks[0].detailRef).id, "paper-1");
  assert.equal(openEvimedSearchReference(config, session, "drugs", output.sourceLinks[1].detailRef).pdfName, "label.pdf");
  assert.equal(openEvimedSearchReference(config, { ...session, binding: "other" }, "literature", output.sourceLinks[0].detailRef), null);
});

test("evidence cards routes proxy submit, card-task (with asset rewriting), and asset bytes", async () => {
  /** @type {Array<{ url: string, init: any }>} */
  const calls = [];
  const account = {
    config: { evimedEvidenceFactoryApiBaseUrl: "https://cards.example.test/api", production: true },
    store: { clearEvimedSearchCredential: async () => {} },
    session: async () => ({ credential: "secret-token-xyz" }),
    confirmSession: async () => {},
    linkedRecord: (_session, category, row) => ({ detailRef: row.id && category !== "trials" && (category !== "drugs" || row.source && (row.pdfName || row.name)) ? `sealed:${category}:${row.id}` : null }),
    fetch: async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url).endsWith("/search/submit")) {
        return {
          ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
          body: Readable.from([Buffer.from(JSON.stringify({
            code: 200, status: "success", data: { task_id: "task-1", keyword: "高血压", status: "pending" },
          }))]),
        };
      }
      if (String(url).includes("/card-task/")) {
        return {
          ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
          body: Readable.from([Buffer.from(JSON.stringify({
            code: 200,
            data: {
              card_id: "c1",
              markdown: "# 结论\n依据 [1] [[来源](https://www.evimed.com/details?id=paper-1)]",
              references: [
                { quote_type: "文献", id: "paper-1", url: { evimed: "https://www.evimed.com/details?id=paper-1" } },
                { quote_type: "指南", id: "guide-2", title: "指南" },
                { quote_type: "说明书", id: "drug-3", url: "https://www.evimed.com/drug-details?source=nmpa&name=label.pdf" },
                { quote_type: "临床试验", id: "trial-4", registerNo: "ChiCTR2400084094" },
                { quote_type: "专利", id: "patent-5" },
              ],
              wechat_cover: "http://192.168.20.129:5211/api/card/asset?path=a/b.png",
            },
          }))]),
        };
      }
      if (String(url).includes("/card/asset?")) {
        return {
          ok: true, status: 200, headers: new Headers({ "content-type": "image/png" }),
          body: Readable.from([Buffer.from([137, 80, 78, 71])]),
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  };
  const store = {
    ensureSessionUser: async () => ({ user: { id: "u1" } }),
    assertCsrf: async () => {},
  };
  const handler = createEvimedEvidenceCardsRoutes({
    store,
    service: new EvimedEvidenceCardsService(/** @type {any} */ (account)),
    maxJsonBytes: 1024 * 1024,
  });

  const resSubmit = makeRes();
  assert.equal(await handler(makeReq("POST", "/api/evimed-evidence-cards/submit", { keyword: "\u200B高血压\u3000治疗" }), resSubmit), true);
  assert.equal(resSubmit.statusCode, 200);
  assert.equal(resSubmit.json().data.data.task_id, "task-1");
  assert.equal(JSON.parse(calls[0].init.body).keyword, "高血压 治疗");

  const resCard = makeRes();
  assert.equal(await handler(makeReq("POST", "/api/evimed-evidence-cards/card-task", { card_id: "c1" }), resCard), true);
  assert.deepEqual(resCard.json().data.data.sourceLinks, [{ url: "https://www.evimed.com/details?id=paper-1", searchCategory: "literature", detailRef: "sealed:literature:paper-1" }]);
  const references = resCard.json().data.data.references;
  assert.deepEqual(references.slice(0, 3).map(row => [row.searchCategory, row.detailRef]), [
    ["literature", "sealed:literature:paper-1"], ["guidelines", "sealed:guidelines:guide-2"], ["drugs", "sealed:drugs:drug-3"],
  ]);
  assert.equal(references[3].detailRef, undefined);
  assert.equal(references[4].detailRef, undefined);
  assert.equal(resCard.json().data.data.wechat_cover, "/api/evimed-evidence-cards/asset?path=a%2Fb.png");

  const resAsset = makeRes();
  assert.equal(await handler(makeReq("GET", "/api/evimed-evidence-cards/asset?path=a%2Fb.png"), resAsset), true);
  assert.equal(resAsset.getHeader("content-type"), "image/png");
  assert.deepEqual(resAsset.buffer(), Buffer.from([137, 80, 78, 71]));
});

test("evidence cards service rejects cleanly with 503 when upstream base URL is unconfigured", async () => {
  const account = {
    config: { evimedEvidenceFactoryApiBaseUrl: "", production: false },
    store: { clearEvimedSearchCredential: async () => {} },
    session: async () => ({ credential: "tok" }),
    confirmSession: async () => {},
    fetch: async () => { throw new Error("should not fetch"); },
  };
  const service = new EvimedEvidenceCardsService(/** @type {any} */ (account));
  await assert.rejects(
    () => service.execute({}, {}, "running-tasks", {}),
    (err) => err?.status === 503 && err?.code === "evimed_evidence_factory_unavailable",
  );
});
