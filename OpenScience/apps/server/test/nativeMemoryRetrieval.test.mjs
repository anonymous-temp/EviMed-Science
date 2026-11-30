// A person's memories found from a question in their own words (2026-11-30): the profile's lines resolve from an engine hit whatever the
// language, a reranker orders, a decision leaves out the unrelated semantic candidates, and every failure keeps what was found.
import assert from "node:assert/strict";
import { test } from "node:test";

import { NativeMemoryStore } from "../src/nativeMemoryStore.mjs";
import { NATIVE_RETRIEVAL, gatherCandidates, keepRelated, pairOverlap, passagesOf, rankCandidates, recordText } from "../src/nativeMemoryRetrieval.mjs";

const ROOT = "viking://user/u1/memories";
const PROFILE = [
  "# 用户",
  "- 目前怀孕 9 周（孕9周）(as of 2026-03-16)",
  "- 对青霉素过敏，此前输液后出现全身皮疹 (as of 2026-03-16)",
  "- 甲减，已开始服用左甲状腺素钠 50 μg qd (as of 2026-03-17)",
  "- 家中南向窗台养有几盆绿萝 (as of 2026-04-13)",
  "- 职业是药师 (as of 2026-03-16)",
  "- 每周三晚上去游泳 (as of 2026-03-18)",
].join("\n");

/** A stub engine: files, and a `find` that answers the files named for a question (the engine's own semantic ranking). */
function engine({ hitsFor = () => [] } = {}) {
  const files = new Map([
    [`${ROOT}/profile.md`, PROFILE],
    [`${ROOT}/notes/咖啡机选购.md`, "- 用户准备买第一台家用咖啡机，关注预算、操作难度、日常维护（2026-04-13）"],
    [`${ROOT}/notes/徒步安排.md`, "- 周六 7:40 在槐安路口北侧集合，8:00 乘中巴出发（2026-04-13）"],
  ]);
  const asked = [];
  const sessions = {
    configured: true,
    engineUser: () => "u1",
    userRoot: () => "viking://user/u1",
    memoryRoot: () => ROOT,
    async tree() { return [...files].map(([uri, body]) => ({ uri, relPath: uri.slice(ROOT.length + 1), isDir: false, size: Buffer.byteLength(body), modTime: "2026-11-30T00:00:00.000Z", tags: [] })); },
    async read(_user, uri) { return files.get(uri) ?? null; },
    async find(_user, query) { asked.push(query); return hitsFor(query).map((rel, index) => ({ uri: `${ROOT}/${rel}`, score: 0.8 - index / 100, text: "", tags: [] })); },
  };
  const overlay = {
    configured: true, files: async () => new Map(), revisionsOfMany: async () => new Map(), attributionCommits: async () => new Map(),
    sources: async () => [], originsOf: async () => new Map(),
  };
  return { asked, store: new NativeMemoryStore({ sessions: /** @type {any} */ (sessions), overlay: /** @type {any} */ (overlay) }) };
}

test("a Chinese question the engine answers with the profile finds the profile line, not nothing (the literal-only defect)", async () => {
  // Before: the profile's lines were kept only when they shared a space-separated word with the question, and 「我对什么药过敏」 is one word.
  const { store } = engine({ hitsFor: () => ["profile.md"] });
  const found = await store.search("u1", "我对什么药过敏");
  assert.ok(found.items.some((item) => item.value.includes("青霉素")), "the allergy line is found");
  assert.ok(found.semantic > 0);
  assert.ok(found.items.length <= NATIVE_RETRIEVAL.documentLines, "without a decision a document brings at most a few of its lines");
  assert.ok(found.items[0].value.includes("青霉素"), "no reranker: the line holding the question's 「过敏」 comes first by shared character pairs");
});

test("a memory that contains the words searched for is found first and stays whatever the decision says", async () => {
  const { store } = engine({ hitsFor: () => ["notes/徒步安排.md", "profile.md"] });
  store.recallDecision = async (_user, _query, memories) => memories.map(() => false);
  const found = await store.search("u1", "绿萝");
  assert.deepEqual(found.items.map((item) => item.value), ["家中南向窗台养有几盆绿萝"], "the literal match stays; the semantic ones judged unrelated go");
  assert.equal(found.decided, true);
});

test("the reranker orders the candidates and the decision keeps what is related", async () => {
  const { store } = engine({ hitsFor: () => ["notes/咖啡机选购.md", "profile.md", "notes/徒步安排.md"] });
  store.rerank = { scores: async (_query, texts) => texts.map((text) => (text.includes("青霉素") ? 0.9 : text.includes("药师") ? 0.5 : 0.1)) };
  const judged = [];
  store.recallDecision = async (_user, _query, memories) => { judged.push(memories.length); return memories.map((memory) => memory.text.includes("青霉素")); };
  const found = await store.search("u1", "我对什么药过敏");
  assert.equal(found.reranked, true);
  assert.deepEqual(found.items.map((item) => item.value), ["对青霉素过敏，此前输液后出现全身皮疹"]);
  assert.ok(judged[0] <= NATIVE_RETRIEVAL.judged);
});

test("a decision that fails or answers the wrong length leaves out nothing beyond the document bound", async () => {
  for (const decide of [async () => { throw new Error("down"); }, async () => null, async () => [true]]) {
    const { store } = engine({ hitsFor: () => ["notes/咖啡机选购.md", "profile.md"] });
    store.recallDecision = decide;
    const found = await store.search("u1", "我对什么药过敏");
    assert.equal(found.decided, false);
    assert.ok(found.items.some((item) => item.value.includes("咖啡机")), "the whole-file hit stays");
    assert.equal(found.items.filter((item) => item.document).length, NATIVE_RETRIEVAL.documentLines);
  }
});

test("a reranker that fails keeps the gathered order", async () => {
  const { store } = engine({ hitsFor: () => ["notes/咖啡机选购.md"] });
  store.rerank = { scores: async () => { throw new Error("timeout"); } };
  const found = await store.search("u1", "家用咖啡机");
  assert.equal(found.reranked, false);
  assert.ok(found.items[0].value.includes("咖啡机"));
});

test("allowRecord narrows the candidates before anything is ranked or decided", async () => {
  const { store } = engine({ hitsFor: () => ["notes/咖啡机选购.md", "profile.md"] });
  const seen = [];
  store.recallDecision = async (_user, _query, memories) => { seen.push(...memories.map((memory) => memory.text)); return memories.map(() => true); };
  const found = await store.search("u1", "我对什么药过敏", { allowRecord: (record) => !record.uri.includes("/notes/") });
  assert.ok(found.items.every((item) => !item.uri.includes("/notes/")));
  assert.ok(seen.every((text) => !text.includes("咖啡机")), "a withheld record is never put to the decision");
});

test("an empty question lists every memory and asks the engine nothing", async () => {
  const { store, asked } = engine({ hitsFor: () => ["profile.md"] });
  const found = await store.search("u1", "  ");
  assert.equal(asked.length, 0);
  assert.equal(found.items.length, 2 + PROFILE.split("\n").length - 1, "two notes and the profile's lines (its title among them)");
});

test("pairOverlap is the share of the question's character pairs a text holds", () => {
  assert.equal(pairOverlap("青霉素过敏", "对青霉素过敏"), 1);
  assert.equal(pairOverlap("青霉素过敏", "家中养绿萝"), 0);
  assert.equal(pairOverlap("", "anything"), 0);
  assert.ok(pairOverlap("Saturday hike", "the hike on Saturday") > 0.5);
});

test("gatherCandidates: literal matches first, then each engine hit's records with a document's lines best first, each once", () => {
  const records = [
    { id: "a", uri: "p", value: "对青霉素过敏", summary: "", document: { uri: "p" } },
    { id: "b", uri: "p", value: "职业是药师", summary: "", document: { uri: "p" } },
    { id: "c", uri: "n", value: "青霉素皮试阴性", summary: "笔记" },
  ];
  const out = gatherCandidates({ query: "青霉素", records, hits: [{ uri: "n" }, { uri: "p" }] });
  assert.deepEqual(out.map((candidate) => [candidate.record.id, candidate.literal]), [["a", true], ["c", true], ["b", false]]);
});

test("rankCandidates and keepRelated are pure over their inputs", async () => {
  const candidates = [{ record: { id: "x", value: "x", summary: "" }, literal: false }, { record: { id: "y", value: "y", summary: "" }, literal: false }];
  const unranked = await rankCandidates("q", candidates, null);
  assert.deepEqual(unranked.ranked.map((candidate) => candidate.record.id), ["x", "y"]);
  const ranked = await rankCandidates("q", candidates, { scores: async () => [0.1, 0.7] });
  assert.deepEqual(ranked.ranked.map((candidate) => [candidate.record.id, candidate.score]), [["y", 0.7], ["x", 0.1]]);
  const kept = await keepRelated("q", ranked.ranked, async (_query, memories) => memories.map((memory) => memory.id === "x"));
  assert.deepEqual(kept.kept.map((candidate) => candidate.record.id), ["x"]);
  assert.equal(kept.dropped, 1);
  assert.equal(recordText({ summary: "标题", value: "正文<!-- MEMORY_FIELDS {} -->" }), "标题\n正文");
});

test("a long memory is read in passages: the reranker scores the ones nearest the question, and the best is what it carries", async () => {
  const filler = (label) => `## ${label}\n${`- ${label}的一条普通记录，与年龄无关。\n`.repeat(90)}`;
  const card = ["# 恩格列净 HFpEF 系统检索", filler("背景"), filler("检索"), "## 纳入标准\n- 纳入年龄定为 40 至 75 岁（2026-05-02）", filler("排除")].join("\n\n");
  assert.ok(card.length > 3 * NATIVE_RETRIEVAL.passageChars, `a card of ${card.length} characters`);
  const passages = passagesOf(card);
  assert.ok(passages.length > 2 && passages.every((passage) => passage.length <= NATIVE_RETRIEVAL.passageChars), "windows within the bound");
  assert.equal(passages.join("\n").replace(/\s+/g, ""), card.replace(/\s+/g, ""), "nothing is lost or repeated");
  const asked = [];
  const rerank = { scores: async (_query, texts) => { asked.push(...texts); return texts.map((text) => (text.includes("40 至 75 岁") ? 0.9 : 0.2)); } };
  const record = { id: "card", uri: "projects/card.md", value: card, summary: "项目卡" };
  const { ranked } = await rankCandidates("纳入年龄定的是什么", [{ record, literal: false }, { record: { id: "n", uri: "n", value: "短笔记", summary: "" }, literal: false }], rerank);
  assert.equal(asked.length, NATIVE_RETRIEVAL.passagesPerRecord + 1, "two passages of the long memory and the short one whole");
  assert.equal(ranked[0].record.id, "card");
  assert.match(ranked[0].passage, /40 至 75 岁/);
  assert.equal(ranked[1].passage, null, "a memory that fits has no passage");
  const decided = [];
  await keepRelated("纳入年龄定的是什么", ranked, async (_query, memories) => { decided.push(...memories.map((memory) => memory.text)); return memories.map(() => true); });
  assert.match(decided[0], /40 至 75 岁/, "the decision reads the passage, not the card's opening");
  assert.equal(passagesOf("短").length, 1);
});
