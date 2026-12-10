import assert from "node:assert/strict";
import test from "node:test";
import { createEvidenceMysqlCards } from "../src/evidenceMysqlCards.mjs";

const zone = { id: "ez_diabetes", title: "Diabetes therapy", definition: {
  keywords: [{ label: "2型糖尿病", terms: ["T2DM"] }, { label: "GLP-1", terms: ["司美格鲁肽"] }], excludeTerms: ["动物实验"],
} };
const body = {
  coreConclusion: [{ content: "Supplied finding.", url: "https://example.org/a" }],
  guide: [{ content: "A guideline paragraph.", url: "https://example.org/a" }],
  clinicalPoint: [{ subtitle: "Population", item: [{ content: "A population limit.", url: "https://example.org/b" }] }],
  reference: [{ title: "Original study", url: "https://example.org/a", rawpdf_txt: "NEVER EXPOSE" }, { title: "Second source", url: "https://example.org/b" }],
  question: [{ text: "NEVER EXPOSE" }], echarts: "NEVER EXPOSE",
};
const row = (extra = {}) => ({ id: "9007199254740997", title: "GLP-1 in T2DM", info: JSON.stringify(body), core_conclusion: "A supplied conclusion.",
  create_time: "2026-10-01 10:00:00", info_updated_at: "2026-10-03 10:00:00", ...extra });
function fixture(rows = [row()], failAt = 0) {
  const calls = []; let released = 0, ended = 0;
  const pool = {
    async getConnection() { return { async query(sql, values) {
      calls.push({ sql, values });
      if (calls.length === failAt) throw new Error("source unavailable");
      return sql.startsWith("SELECT") ? [rows, []] : [[], []];
    }, release() { released += 1; } }; },
    async end() { ended += 1; },
  };
  return { adapter: createEvidenceMysqlCards({ pool }), calls, released: () => released, ended: () => ended };
}

test("the supplier returns bounded unique cards with stable bigint identity and original sources", async () => {
  const f = fixture([row(), row(), row({ id: "2", title: "Another card" })]);
  const cards = await f.adapter.list(zone, { limit: 2 });
  assert.deepEqual(cards.map(card => card.id), ["9007199254740997", "2"]);
  assert.equal(cards[0].sourceCount, 2, "repeated source links and info associations do not inflate the count");
  assert.equal(cards[0].certainty, null);
  assert.equal(cards[0].conclusion, "A supplied conclusion.");
  assert.equal(cards[0].detail.href, "/app/frontier/zones/ez_diabetes/source-cards/9007199254740997");
  assert.equal(cards[0].updatedAt, "2026-10-03T10:00:00", "the source's unspecified timezone is not invented");
  assert.equal(f.released(), 1);
  assert.equal(f.calls[2].values.at(-1), 2);
  const same = await f.adapter.list(zone);
  assert.equal(cards[0].version, same[0].version);
  await f.adapter.close(); assert.equal(f.ended(), 1);
});

test("every read is session read-only and requires published, active source infos and both public parent topics", async () => {
  const f = fixture(); await f.adapter.list(zone);
  assert.deepEqual(f.calls.slice(0, 2).map(call => call.sql), ["SET SESSION TRANSACTION READ ONLY", "SET SESSION MAX_EXECUTION_TIME=5000"]);
  const sql = f.calls[2].sql;
  for (const predicate of ["c.status = 1", "ct.is_pub = 0", "ct.status = 1", "ct.is_deleted = 0", "i.status = 1", "i.is_deleted = 0", "it.is_pub = 0", "it.status = 1", "it.is_deleted = 0"]) assert(sql.includes(predicate), predicate);
  assert.match(sql, /evidence_card_info_relation/);
  assert.match(sql, /UNION\s+SELECT id AS card_id, info_id FROM evidence_card WHERE info_id IS NOT NULL/);
  assert.match(sql, /GROUP BY c\.id ORDER BY c\.create_time DESC, c\.id DESC LIMIT \?/);
  await f.adapter.detail(zone, "123");
  assert.match(f.calls[5].sql, /AND c\.id = \?/);
  assert.equal(f.calls[5].values.at(-2), "123");
  assert.equal(f.calls[5].values.at(-1), 1);
  assert(f.calls[5].sql.includes("ct.is_pub = 0") && f.calls[5].sql.includes("it.is_pub = 0"));
});

test("all keyword groups and exclusions use primary titles, never a background body mention", async () => {
  const f = fixture(); await f.adapter.list(zone);
  const { sql, values } = f.calls[2];
  assert.equal((sql.match(/REGEXP_LIKE\(LOWER\(CONCAT_WS\(' ', c.title, i.name\)\)/g) ?? []).length, 3);
  assert(sql.includes("NOT REGEXP_LIKE"));
  assert.match(values[0], /2型糖尿病/); assert.match(values[0], /t2dm/);
  assert.match(values[1], /glp-1/); assert.match(values[1], /司美格鲁肽/);
  assert.match(values[2], /动物实验/);
  const condition = sql.slice(sql.indexOf("WHERE c.status"));
  assert(!condition.includes("core_conclusion") && !condition.includes("c.info"));
  assert(new RegExp(values[0], "u").test("t2dm therapy"));
  assert(!new RegExp(values[0], "u").test("pret2dmvariant therapy"));
});

test("literal metacharacters and SQL-like input remain parameters; invalid definitions do not query", async () => {
  const f = fixture();
  await f.adapter.list({ ...zone, definition: { keywords: [{ label: "A.*%_' OR 1=1", terms: [] }], excludeTerms: [] } });
  assert(!f.calls[2].sql.includes("A.*%_"));
  const pattern = f.calls[2].values[0];
  assert(new RegExp(pattern, "u").test("a.*%_' or 1=1"));
  assert(!new RegExp(pattern, "u").test("abcZZ or 1=1"));
  for (const definition of [null, {}, { keywords: [] }, { keywords: [{ label: "" }] }, { keywords: Array(5).fill({ label: "x" }) }]) {
    const empty = fixture(); assert.deepEqual(await empty.adapter.list({ ...zone, definition }), []); assert.equal(empty.calls.length, 0);
  }
});

test("details project only allowed sections and safe source links, retaining supplied text without executing HTML", async () => {
  const unsafeBody = { ...body, guide: [
    { content: "<b>Literal text</b>", url: "javascript:alert(1)" },
    { content: "Unsafe credentials", url: "https://fixture-user:test-only-password@example.org/c" },
    { content: "Unsafe spacing", url: "https://example.org/\n" },
  ] };
  const f = fixture([row({ info: JSON.stringify(unsafeBody) })]); const detail = await f.adapter.detail(zone, "9007199254740997");
  assert.equal(detail.card.sourceCount, 2);
  assert.deepEqual(detail.matchedTerms, ["2型糖尿病", "GLP-1"]);
  assert.equal(detail.sections.find(section => section.key === "guide").paragraphs[0].text, "Literal text");
  assert(detail.sections.find(section => section.key === "guide").paragraphs.every(paragraph => paragraph.url === null));
  assert(detail.sources.some(source => source.label === "Original study"));
  assert(!JSON.stringify(detail).includes("NEVER EXPOSE"));
  assert.equal(detail.contentAvailable, true);
});

test("legacy prose stays readable while malformed or oversized JSON falls back to the supplied conclusion", async () => {
  for (const info of ['{"coreConclusion": broken', "x".repeat(2 * 1024 * 1024 + 1), null]) {
    const f = fixture([row({ info })]); const detail = await f.adapter.detail(zone, "1");
    assert.equal(detail.contentAvailable, false); assert.equal(detail.card.sourceCount, 0);
    assert.deepEqual(detail.sections, [{ key: "coreConclusion", title: "核心结论", paragraphs: [{ text: "A supplied conclusion.", url: null }] }]);
  }
  const prose = fixture([row({ info: "A legacy paragraph.", core_conclusion: null })]);
  const detail = await prose.adapter.detail(zone, "1");
  assert.equal(detail.contentAvailable, true);
  assert.equal(detail.sections[0].paragraphs[0].text, "A legacy paragraph.");
});

test("unknown or no-longer-visible detail returns null, and invalid ids never acquire a connection", async () => {
  const f = fixture([]); assert.equal(await f.adapter.detail(zone, "123"), null); assert.equal(f.released(), 1);
  for (const id of ["", "1 OR 1=1", "-1", "123456789012345678901"]) {
    const invalid = fixture(); assert.equal(await invalid.adapter.detail(zone, id), null); assert.equal(invalid.calls.length, 0);
  }
});

test("unsafe numeric identifiers are rejected instead of linking to a rounded card", async () => {
  const f = fixture([row({ id: Number.MAX_SAFE_INTEGER + 2 })]);
  assert.deepEqual(await f.adapter.list(zone), []);
});

test("source timeouts and setup failures release their connection and never manufacture cards", async () => {
  for (const failAt of [1, 2, 3]) {
    const f = fixture([], failAt); await assert.rejects(f.adapter.list(zone), /source unavailable/); assert.equal(f.released(), 1);
  }
});

test("query limits remain finite and capped", async () => {
  for (const [requested, expected] of [[0, 3], [-10, 1], [9999, 50], [Number.NaN, 3], [Number.POSITIVE_INFINITY, 50]]) {
    const f = fixture(); await f.adapter.list(zone, { limit: requested }); assert.equal(f.calls[2].values.at(-1), expected);
  }
});

test("bound topic reads query directly by mysql_topic_id without keyword regexes and preserve visibility filters", async () => {
  const f = fixture([row({ id: "501", title: "Direct bound card" }), row({ id: "501", title: "Direct bound card" }), row({ id: "502", title: "Second card" })]);
  const cards = await f.adapter.listByTopicId(zone, "929", { limit: 10 });
  assert.deepEqual(cards.map(card => card.id), ["501", "502"]);
  assert.deepEqual(f.calls.slice(0, 2).map(call => call.sql), ["SET SESSION TRANSACTION READ ONLY", "SET SESSION MAX_EXECUTION_TIME=5000"]);
  const sql = f.calls[2].sql;
  assert(!sql.includes("REGEXP_LIKE"), "bound topic queries never depend on keyword regex recall");
  assert(sql.includes("(c.topic_id = ? OR i.topic_id = ?)"));
  assert(sql.includes("c.status = 1") && sql.includes("ct.is_pub = 0") && sql.includes("it.is_pub = 0"));
  assert.deepEqual(f.calls[2].values, ["929", "929", 10]);

  const detail = await f.adapter.detailByTopicId(zone, 929, "501");
  assert.equal(detail.card.id, "501");
  assert.deepEqual(f.calls[5].values, ["929", "929", "501", 1]);

  for (const badTopic of ["", "0", "-5", "1 OR 1=1", null]) {
    const empty = fixture();
    assert.deepEqual(await empty.adapter.listByTopicId(zone, badTopic), []);
    assert.equal(await empty.adapter.detailByTopicId(zone, badTopic, "501"), null);
    assert.equal(empty.calls.length, 0);
  }
});

test("listPublicTopics reads public active legacy topics with cursor pagination and rejects unsafe ids", async () => {
  const topicRows = [
    { id: "12", title: "GLP-1 与肥胖管理", description: "<b>代谢专题</b>", create_time: "2026-09-01 08:00:00", update_time: "2026-10-01 09:00:00" },
    { id: Number.MAX_SAFE_INTEGER + 2, title: "Unsafe numeric id", description: "", create_time: null, update_time: null },
    { id: "15", title: "   ", description: "Blank title skipped", create_time: null, update_time: null },
  ];
  const f = fixture(topicRows);
  const topics = await f.adapter.listPublicTopics({ afterId: 10, limit: 200 });
  assert.deepEqual(topics, [{
    id: "12",
    title: "GLP-1 与肥胖管理",
    description: "代谢专题",
    createdAt: "2026-09-01T08:00:00",
    updatedAt: "2026-10-01T09:00:00",
  }]);
  assert.deepEqual(f.calls.slice(0, 2).map(call => call.sql), ["SET SESSION TRANSACTION READ ONLY", "SET SESSION MAX_EXECUTION_TIME=5000"]);
  const sql = f.calls[2].sql;
  assert(sql.includes("FROM evidence_topic"));
  assert(sql.includes("id != 1") && sql.includes("is_deleted = 0") && sql.includes("status = 1") && sql.includes("is_pub = 0"));
  assert.deepEqual(f.calls[2].values, ["10", 200]);
});
