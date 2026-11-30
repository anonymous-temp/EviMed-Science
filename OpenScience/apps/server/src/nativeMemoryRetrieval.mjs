/**
 * Finding a person's memories from a question in their own words: what `NativeMemoryStore.search` hands the memory page's search box
 * and the agent-memory API's recall (2026-11-30).
 *
 * Retrieve widely, then decide (owner, 2026-11-30: 「decision RAG，基于决策模型做的」): candidates come from the two channels the
 * store already had — the question's words inside a memory's text (literal) and the engine's own semantic `find` (whole files) — and a
 * file the engine finds that the page lists line by line (the profile) brings its lines as candidates. A reranker orders them, and a
 * decision model then says of each semantic candidate whether it is related to the question, so a question nothing answers comes back
 * empty instead of padded with the nearest neighbours.
 *
 * Hidden knowledge (rca1130 recall probe on a lab engine, the product's own extraction snapshots: 116 questions over eight 2–25-file
 * stores and 148 over six synthetic users' 34–54-file stores after 30–40 conversations; `docs/superpowers/plans/2026-11-04-memory-capsule-proving-plan.md` §13.15):
 *
 *  - **The literal-only defect was the resolution of the profile.** The engine's hit names a file; the profile's records are its lines,
 *    and the search kept only the lines sharing a space-separated word with the question. A Chinese question has no spaces, so it is one
 *    "word" no line contains, and every semantic hit on the profile resolved to nothing. The agent API withholds people/ and
 *    safety_notes/ files (`sourcePrivacyOf`), so for a patient asking 「我对什么药过敏」 the profile line was the only answer it could
 *    give, and it gave none. A document's lines are now candidates like any record, ordered by the reranker or, without one, by the
 *    share of the question's character pairs each holds (`pairOverlap` — a ranking of candidates the engine already found, never a
 *    filter over language). On the accumulated stores the API's hit@5 went from 0.69 to 0.87.
 *  - **A long memory is read in passages** (`passagesOf`): eight of the twelve answers still missed sat past the first 1,600 characters
 *    of a project's card, beyond what the reranker reads of a document and what the API returns of a memory.
 *  - **What did not help**: a model rewriting the question into keywords and statements before searching (+0.01 hit@5 on the large
 *    stores for a DeepSeek call and 1.0 s a question, 2.2 s at p90), line vectors of our own beside the engine's (+0.00), and reranking
 *    every record (+0.01). None of them is built; the engine's index stays the only vector store of a person's memory.
 *  - **The decision.** No reranker score separates the answer from an unanswerable question on both store sizes (0.6 let 9% of the
 *    abstention questions through on the large stores, 0.7 dropped 13% of the answers on the small ones); the decision model's
 *    probability that a memory is related does at one cut (`J24`, `judgeSites.mjs`, 0.7), and the other decision model measured, 百炼's
 *    `decision-model-preview`, does not. It is asked of semantic candidates only: a memory that contains the very words searched for is
 *    the page's literal match and stays. Where J24 does not settle — TypeSafe answers HTTP 451 to the Beijing host — the composition root
 *    asks DeepSeek Flash the same question (`nativeMemoryRecallDecision.mjs`, as accurate on the same heads); with no decision at all
 *    nothing is dropped and the ranked order stands, as before.
 *
 * @module nativeMemoryRetrieval
 */

/** Bounds on one search, each with its reason: the engine's hits read (its own `find` ranking, as before), the lines of one document
 *  kept beside each other when no decision is made (a profile hit would otherwise bring every line), the semantic candidates one
 *  decision call reads (the J24 site's bound), and how a long memory is read: in passages of at most `passageChars` characters, under
 *  the reranker's 2,000-character window and the agent API's, the `passagesPerRecord` that share most with the question scored. */
export const NATIVE_RETRIEVAL = Object.freeze({ engineHits: 25, documentLines: 4, judged: 12, passageChars: 1_500, passagesPerRecord: 2 });

/** A record's searchable text: its title and body, without the engine's hidden field block. @param {any} record */
export function recordText(record) {
  return `${record.summary ? `${record.summary}\n` : ""}${String(record.value ?? "").replace(/<!-- MEMORY_FIELDS[\s\S]*?-->/g, "").trim()}`.trim();
}

/** Text without spacing, punctuation or symbols, NFKC, lower case: what two renderings of one wording share. @param {unknown} text */
function compact(text) {
  return String(text ?? "").normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}\p{Cf}]+/gu, "");
}

/** @param {string} text @returns {Set<string>} */
function pairs(text) {
  const characters = [...compact(text)];
  const found = new Set();
  for (let index = 0; index + 1 < characters.length; index += 1) found.add(characters[index] + characters[index + 1]);
  return found;
}

/**
 * The share of the question's adjacent character pairs that a text holds, 0 to 1. Orders the lines of a document the engine already
 * found when no reranker answers; it decides nothing about whether a line is relevant.
 * @param {string} query @param {string} text
 */
export function pairOverlap(query, text) {
  const asked = pairs(query);
  if (!asked.size) return 0;
  const held = pairs(text);
  let shared = 0;
  for (const pair of asked) if (held.has(pair)) shared += 1;
  return shared / asked.size;
}

/** @param {string} block @param {number} max @returns {string[]} the block in pieces of at most `max` characters, cut at line ends */
function cutLines(block, max) {
  const pieces = [];
  let piece = "";
  for (const line of block.split("\n")) {
    for (let at = 0; at < Math.max(1, line.length); at += max) {
      const part = line.slice(at, at + max);
      if (piece && piece.length + 1 + part.length > max) { pieces.push(piece); piece = ""; }
      piece = piece ? `${piece}\n${part}` : part;
    }
  }
  if (piece.trim()) pieces.push(piece);
  return pieces;
}

/**
 * A memory's passages: its blocks — a Markdown heading and what follows it, or a paragraph — packed in order into windows of at most
 * `max` characters, a block longer than that cut at line ends. Text that fits is one passage. A project's card runs to thousands of
 * characters, and on 148 recall questions over accumulated stores eight of the twelve answers the search could not place sat past the
 * first 1,600 characters of one: the reranker reads a document's first 2,000 and the agent API returns a memory's first 2,000.
 * @param {string} text @param {number} [max]
 */
export function passagesOf(text, max = NATIVE_RETRIEVAL.passageChars) {
  const value = String(text ?? "");
  if (value.length <= max) return [value];
  /** @type {string[]} */
  const blocks = [];
  /** @type {string[]} */
  let current = [];
  for (const line of value.split("\n")) {
    if ((/^#{1,6}\s/.test(line) || !line.trim()) && current.some((held) => held.trim())) { blocks.push(current.join("\n")); current = []; }
    if (line.trim()) current.push(line);
  }
  if (current.length) blocks.push(current.join("\n"));
  /** @type {string[]} */
  const windows = [];
  let window = "";
  for (const piece of blocks.flatMap((block) => (block.length > max ? cutLines(block, max) : [block]))) {
    if (window && window.length + 1 + piece.length > max) { windows.push(window); window = ""; }
    window = window ? `${window}\n${piece}` : piece;
  }
  if (window) windows.push(window);
  return windows.length ? windows : [value.slice(0, max)];
}

/**
 * The candidates of one question: every record holding the question's words, then each engine hit's records in the engine's order —
 * a document's lines best first by `pairOverlap` — each once.
 * @param {{ query: string, records: readonly any[], hits: readonly { uri: string }[] }} input
 * @returns {{ record: any, literal: boolean }[]}
 */
export function gatherCandidates({ query, records, hits }) {
  const text = String(query ?? "").trim().toLowerCase();
  const seen = new Set();
  /** @type {{ record: any, literal: boolean }[]} */
  const out = [];
  for (const record of text ? records : []) {
    if (!`${record.summary}\n${record.value}`.toLowerCase().includes(text) || seen.has(record.id)) continue;
    seen.add(record.id);
    out.push({ record, literal: true });
  }
  for (const hit of hits) {
    const found = records.filter((record) => record.uri === hit.uri && !seen.has(record.id));
    const ordered = found.length > 1 ? found.map((record) => ({ record, share: pairOverlap(text, record.value) }))
      .sort((left, right) => right.share - left.share).map((entry) => entry.record) : found;
    for (const record of ordered) {
      seen.add(record.id);
      out.push({ record, literal: false });
    }
  }
  return out;
}

/**
 * Order the candidates by the reranker's scores when it answers, else keep the gathered order. Never drops a candidate. A long memory is
 * scored by its `passagesPerRecord` passages that share most with the question (`passagesOf`), at the best of them, and carries that
 * passage as `passage` — what the decision reads and what the agent API returns of it. A short one has none.
 * @param {string} query @param {{ record: any, literal: boolean }[]} candidates
 * @param {{ scores?: (query: string, texts: string[]) => Promise<(number | null)[] | null> } | null} rerank
 * @returns {Promise<{ ranked: { record: any, literal: boolean, score: number | null, passage: string | null }[], reranked: boolean }>}
 */
export async function rankCandidates(query, candidates, rerank) {
  const asked = String(query ?? "").toLowerCase();
  /** @type {string[]} */
  const documents = [];
  /** @type {{ candidate: number, passage: string | null }[]} */
  const owners = [];
  candidates.forEach((candidate, index) => {
    const text = recordText(candidate.record);
    const passages = passagesOf(text);
    if (passages.length === 1) { documents.push(text); owners.push({ candidate: index, passage: null }); return; }
    const title = candidate.record.summary ? `${candidate.record.summary}\n` : "";
    const chosen = passages.map((passage, at) => ({ passage, at, share: pairOverlap(asked, passage) + (asked && passage.toLowerCase().includes(asked) ? 1 : 0) }))
      .sort((left, right) => right.share - left.share || left.at - right.at).slice(0, NATIVE_RETRIEVAL.passagesPerRecord);
    for (const { passage, at } of chosen) {
      documents.push(at === 0 || !title ? passage : `${title}${passage}`);
      owners.push({ candidate: index, passage });
    }
  });
  const scores = documents.length > 1 && typeof rerank?.scores === "function" ? await rerank.scores(query, documents).catch(() => null) : null;
  const ranked = candidates.map((candidate, index) => {
    const own = owners.map((owner, at) => ({ ...owner, score: scores?.[at] ?? null })).filter((owner) => owner.candidate === index);
    const best = own.reduce((top, owner) => (owner.score !== null && (top.score === null || owner.score > top.score) ? owner : top), own[0]);
    return { ...candidate, score: best.score, passage: best.passage, index };
  });
  if (scores) ranked.sort((left, right) => (right.score ?? -1) - (left.score ?? -1) || left.index - right.index);
  return { ranked: ranked.map(({ index: _index, ...candidate }) => candidate), reranked: Boolean(scores) };
}

/**
 * Keep what is related. Literal candidates always stay. The first `judged` semantic candidates are put to the decision; with an answer,
 * those it marks unrelated go, and so do the semantic candidates past them (ranked lower than everything it read). Without one, nothing
 * is decided: the semantic candidates stay, at most `documentLines` lines of any one document.
 * @template {{ record: any, literal: boolean, score: number | null, passage?: string | null }} C
 * @param {string} query @param {C[]} ranked
 * @param {((query: string, memories: { id: string, text: string }[]) => Promise<boolean[] | null>) | null} decide
 * @returns {Promise<{ kept: C[], decided: boolean, dropped: number }>}
 */
export async function keepRelated(query, ranked, decide) {
  const semantic = ranked.filter((candidate) => !candidate.literal);
  const head = semantic.slice(0, NATIVE_RETRIEVAL.judged);
  const verdicts = head.length && decide
    ? await decide(query, head.map((candidate) => ({ id: String(candidate.record.id), text: candidate.passage ?? recordText(candidate.record) }))).catch(() => null) : null;
  if (Array.isArray(verdicts) && verdicts.length === head.length) {
    const keep = new Set(head.filter((_, index) => verdicts[index] === true));
    const kept = ranked.filter((candidate) => candidate.literal || keep.has(candidate));
    return { kept, decided: true, dropped: ranked.length - kept.length };
  }
  /** @type {Map<string, number>} */
  const perDocument = new Map();
  const kept = ranked.filter((candidate) => {
    if (candidate.literal || !candidate.record.document) return true;
    const key = String(candidate.record.document.uri ?? candidate.record.uri);
    perDocument.set(key, (perDocument.get(key) ?? 0) + 1);
    return /** @type {number} */ (perDocument.get(key)) <= NATIVE_RETRIEVAL.documentLines;
  });
  return { kept, decided: false, dropped: ranked.length - kept.length };
}
