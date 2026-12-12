import assert from "node:assert/strict";
import test from "node:test";
import { createEvidenceCardRelevance } from "../src/evidenceCardRelevance.mjs";
import { EVIDENCE_CARD_MATCHES_SQL } from "../src/evidenceCardMatchPersistence.mjs";

const zone = { id: "zone-diabetes-insulin", title: "2型糖尿病 × 胰岛素治疗", definition: { type: "disease-strategy", scope: "以2型糖尿病患者的外源性胰岛素治疗为主体。",
  include: "外源性胰岛素方案及强化治疗", exclude: "仅胰岛素抵抗生理机制或口服药物", keywords: [{ label: "2型糖尿病", terms: ["T2DM"] }, { label: "胰岛素", terms: ["insulin"] }], excludeTerms: [] } };
const card = (id, extra = {}) => ({ provider: "evimed-mysql", id, version: `version-${id}`, title: `Card ${id}`, conclusion: "A supplied conclusion.", updatedAt: null, producer: { name: "EviMed 证据库" }, ...extra });
function fixture({ cards = [card("1")], verdicts = {}, missingReason = false, available = true, fail = false, budget = null, gate = null } = {}) {
  const cache = new Map(), calls = [], writes = []; let sourceReads = 0, detailReads = 0, closes = 0;
  const state = { cards };
  const database = { async query(sql, values) {
    if (sql.startsWith("SELECT")) return { rows: values[0].flatMap(key => cache.has(key) ? [cache.get(key)] : []) };
    if (sql.startsWith("INSERT")) for (const row of JSON.parse(values[0])) { cache.set(row.cache_key, row); writes.push(row); }
    return { rows: [] };
  } };
  const editor = { available, async callJson(messages, limits) {
    calls.push({ messages, limits }); if (gate) await gate(); if (fail) throw Error("model unavailable");
    const numbers = [...messages[1].content.matchAll(/^\[(\d+)\] 证据卡片/gm)].map(match => Number(match[1]));
    return { judgements: numbers.map(n => ({ item: n, zone: "Z1", verdict: verdicts[n] ?? "core", ...(missingReason ? {} : { reason: `依据原有结论判定条目 ${n} 的主题。` }) })) };
  } };
  const adapter = { async list(_zone, options) { sourceReads++; assert.equal(options.limit, 50); return state.cards; },
    async detail(_zone, id) { detailReads++; const found = state.cards.find(value => value.id === id); return found ? { card: found, sections: [], sources: [], matchedTerms: ["2型糖尿病", "胰岛素"] } : null; },
    async close() { closes++; } };
  const service = createEvidenceCardRelevance({ adapter, editor, database, budget });
  return { service, editor, state, cache, calls, writes, sourceReads: () => sourceReads, detailReads: () => detailReads, closes: () => closes };
}

test("only core subjects display; related background and out decisions are retained without source content", async () => {
  const f = fixture({ cards: [card("1"), card("2"), card("3")], verdicts: { 1: "core", 2: "related", 3: "out" } });
  assert.deepEqual((await f.service.list(zone)).map(value => value.id), ["1"]);
  assert.deepEqual(f.writes.map(row => row.verdict), ["core", "related", "out"]);
  assert(f.writes.every(row => !Object.hasOwn(row, "title") && !Object.hasOwn(row, "conclusion")));
  assert.equal(f.calls[0].limits.timeoutMs, 30000);
  assert.match(f.calls[0].messages[1].content, /外源性胰岛素方案及强化治疗/);
  assert.match(f.calls[0].messages[1].content, /仅胰岛素抵抗生理机制或口服药物/);
  assert.match(f.calls[0].messages[0].content, /related 不会展示/);
  await f.service.list(zone);
  assert.equal(f.calls.length, 1, "including out decisions prevents repeated judgement");
  assert.equal(f.sourceReads(), 4, "source visibility is read again even for cached decisions");
});

test("a disabled or failed editor, exhausted budget and missing reasons never publish lexical matches", async () => {
  for (const options of [{ available: false }, { fail: true }, { missingReason: true }, { budget: async () => ({ state: "exhausted" }) }, { budget: async () => { throw Error("budget unavailable"); } }]) {
    const f = fixture(options); assert.deepEqual(await f.service.list(zone), []); assert.equal(f.cache.size, 0);
  }
});

test("definition, title and source-version changes invalidate decisions; order-only changes do not", async () => {
  const f = fixture(); await f.service.list(zone); assert.equal(f.calls.length, 1);
  await f.service.list({ ...zone, definition: Object.fromEntries(Object.entries(zone.definition).reverse()) }); assert.equal(f.calls.length, 1);
  await f.service.list({ ...zone, definition: { ...zone.definition, exclude: "Different exclusion" } }); assert.equal(f.calls.length, 2);
  await f.service.list({ ...zone, title: "A revised zone title" }); assert.equal(f.calls.length, 3);
  f.state.cards = [card("1", { version: "new-source-version" })]; await f.service.list(zone); assert.equal(f.calls.length, 4);
});

test("an unavailable editor retains unchanged cached core decisions but cannot admit changed or unjudged sources", async () => {
  const f = fixture(); await f.service.list(zone);
  f.editor.available = false;
  assert.deepEqual((await f.service.list(zone)).map(value => value.id), ["1"]);
  assert.equal((await f.service.detail(zone, "1")).card.id, "1");
  f.state.cards = [card("1", { version: "new-source-version" }), card("2")];
  assert.deepEqual(await f.service.list(zone), []);
  assert.equal(await f.service.detail(zone, "1"), null);
  assert.equal(f.calls.length, 1);
  f.state.cards = [];
  const before = f.sourceReads();
  assert.deepEqual(await f.service.list(zone), []);
  assert.equal(f.sourceReads() - before, 1, "an empty source list does not incur a redundant read");
});

test("withdrawn or changed cards cannot survive an in-flight judgement or a previously cached core", async () => {
  let release; const blocked = new Promise(resolve => { release = resolve; });
  const f = fixture({ gate: () => blocked });
  const pending = f.service.list(zone);
  while (!f.calls.length) await new Promise(resolve => setImmediate(resolve));
  f.state.cards = []; release();
  assert.deepEqual(await pending, []);
  assert.equal(await f.service.detail(zone, "1"), null);
  f.state.cards = [card("1", { version: "changed" })];
  const detail = await f.service.detail(zone, "1");
  assert.equal(detail.card.version, "changed"); assert.equal(f.calls.length, 2);
});

test("detail rechecks the source and shows the stored subject reason, not a quality score", async () => {
  const f = fixture(); const detail = await f.service.detail(zone, "1");
  assert.match(detail.matchReason, /原有结论/); assert.deepEqual(detail.matchedTerms, ["2型糖尿病", "胰岛素"]);
  assert.equal(f.detailReads(), 2);
  await f.service.close(); assert.equal(f.closes(), 1); assert.equal(await f.service.detail(zone, "1"), null);
});

test("concurrent reads share one zone judgement and results are bounded after core filtering", async () => {
  let release; const gate = new Promise(resolve => { release = resolve; });
  const f = fixture({ cards: [card("1"), card("2")], gate: () => gate });
  const pending = [f.service.list(zone, { limit: 1 }), f.service.list(zone, { limit: 1 })];
  while (!f.calls.length) await new Promise(resolve => setImmediate(resolve));
  release();
  assert.deepEqual((await Promise.all(pending)).map(cards => cards.length), [1, 1]);
  assert.equal(f.calls.length, 1);
});

test("at most fifty candidates enter batches of twelve and source conclusions remain available beyond the short lead", async () => {
  const f = fixture({ cards: Array.from({ length: 60 }, (_, i) => card(String(i + 1), { conclusion: `${"A".repeat(350)} Basal insulin treatment.` })) });
  assert.equal((await f.service.list(zone, { limit: 50 })).length, 50);
  assert.equal(f.calls.length, 5);
  for (const call of f.calls) {
    assert([...call.messages[1].content.matchAll(/^\[\d+\] 证据卡片/gm)].length <= 12);
    assert.match(call.messages[1].content, /Basal insulin treatment/);
  }
  assert.match(EVIDENCE_CARD_MATCHES_SQL, /reason varchar\(600\)/);
  assert(!/conclusion|source_body/.test(EVIDENCE_CARD_MATCHES_SQL));
});

test("synced bound topic cards display first without LLM judgement and supplement with lexical core matches when below limit", async () => {
  const direct = [card("100", { title: "Bound Card 100" }), card("101", { title: "Bound Card 101" })];
  const lexical = [card("101", { title: "Bound Card 101" }), card("200", { title: "Lexical Core 200" }), card("201", { title: "Lexical Out 201" })];
  const calls = [];
  const cache = new Map();
  const database = { async query(sql, values) {
    if (sql.startsWith("SELECT")) return { rows: values[0].flatMap(key => cache.has(key) ? [cache.get(key)] : []) };
    if (sql.startsWith("INSERT")) for (const row of JSON.parse(values[0])) cache.set(row.cache_key, row);
    return { rows: [] };
  } };
  const editor = { available: true, async callJson(messages) {
    calls.push(messages);
    const numbers = [...messages[1].content.matchAll(/^\[(\d+)\] 证据卡片/gm)].map(match => Number(match[1]));
    return { judgements: numbers.map(n => ({ item: n, zone: "Z1", verdict: n === 3 ? "out" : "core", reason: `判定 ${n}` })) };
  } };
  let lexicalReads = 0;
  const adapter = {
    async listByTopicId(_zone, topicId, options) {
      assert.equal(topicId, "929");
      return direct.slice(0, options.limit);
    },
    async detailByTopicId(_zone, topicId, id) {
      assert.equal(topicId, "929");
      const found = direct.find(item => item.id === id);
      return found ? { card: found, sections: [], sources: [], matchedTerms: [] } : null;
    },
    async list() { lexicalReads += 1; return lexical; },
    async detail(_zone, id) {
      const found = lexical.find(item => item.id === id);
      return found ? { card: found, sections: [], sources: [], matchedTerms: ["2型糖尿病"] } : null;
    },
    async close() {},
  };
  const syncStore = { async findSyncedMysqlTopicId(pgZoneId) { return pgZoneId === zone.id ? "929" : null; } };
  const service = createEvidenceCardRelevance({ adapter, editor, database, syncStore });

  // Limit satisfied purely by bound cards: zero lexical reads, zero LLM calls.
  const exact = await service.list(zone, { limit: 2 });
  assert.deepEqual(exact.map(item => item.id), ["100", "101"]);
  assert.equal(calls.length, 0);
  assert.equal(lexicalReads, 0);

  // Direct detail returns immediately with bound reason and zero LLM calls.
  const boundDetail = await service.detail(zone, "100");
  assert.equal(boundDetail.card.id, "100");
  assert.match(boundDetail.matchReason, /同步关联/);
  assert.equal(calls.length, 0);

  // Limit higher than bound count: merges deduplicated lexical core matches after bound cards.
  const merged = await service.list(zone, { limit: 4 });
  assert.deepEqual(merged.map(item => item.id), ["100", "101", "200"]);
  assert.equal(calls.length, 1);

  // Even when editor is unavailable or zone has no definition, bound cards still display.
  editor.available = false;
  const withoutEditor = await service.list({ id: zone.id, title: zone.title, definition: null }, { limit: 5 });
  assert.deepEqual(withoutEditor.map(item => item.id), ["100", "101"]);
});
