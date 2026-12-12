import { setTimeout as delay } from "node:timers/promises";

const EUTILS = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/";
const LOOKUP_TIMEOUT_MS = 4_500;
const REQUEST_INTERVAL_MS = 350;
const SEARCH_LIMIT = 12;
const PRODUCT_LIMIT = 2;
const INDICATION_LIMIT = 3;
const MAX_RESPONSE_BYTES = 256 * 1024;
const DOCUMENT_TYPES = ["Practice Guideline", "Guideline", "Consensus Statement", "Consensus Development Conference"];
const EXCLUDED_TYPES = ["Published Erratum", "Retracted Publication", "Retraction of Publication", "Editorial", "Comment", "Letter"];
const CONSENSUS_TITLE = '(consensus[ti] AND (statement[ti] OR recommendation[ti] OR recommendations[ti] OR report[ti] OR paper[ti] OR expert[ti]))';
const GUIDELINE_TITLE = '("clinical practice guideline"[ti] OR "clinical practice guidelines"[ti] OR "guideline update"[ti])';
const DOCUMENT_QUERY = `(${DOCUMENT_TYPES.map((type) => `"${type}"[pt]`).join(" OR ")} OR ${CONSENSUS_TITLE} OR ${GUIDELINE_TITLE}) NOT (${EXCLUDED_TYPES.map((type) => `"${type}"[pt]`).join(" OR ")})`;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
let nextRequestAt = 0;

/**
 * @typedef {{ product: string, indication: string, productTerms?: readonly string[], indicationTerms?: readonly string[] }} GuidelineIdentity
 * @typedef {{ uid?: string, title?: string, source?: string, fulljournalname?: string, pubtype?: string[],
 *   pubdate?: string, epubdate?: string }} PubMedSummary
 * @typedef {import("./evidenceZoneProducts.mjs").ProductFact & {
 *   eventLabel: string, referenceScope: "product" | "indication"
 * }} GuidelineReference
 * @typedef {{ status: "available" | "unavailable" | "unsupported", facts: GuidelineReference[] }} GuidelineLookupResult
 */

/** @param {string} value */
function searchText(value) {
  return value.normalize("NFKC").toLowerCase().replace(/\bher2\s*\+/g, "her2 positive")
    .replace(/[^\p{Script=Latin}\p{N}]+/gu, " ").trim();
}

/** @param {readonly string[]} values */
function searchTerms(values) {
  // An acronym in an otherwise untranslated indication cannot stand for its population.
  return [...new Set(values.filter((value) => !/\p{Script=Han}/u.test(value)).map(searchText))]
    .filter((term) => /[a-z]{2}/.test(term) && term.length <= 120).slice(0, 4);
}

/** @param {readonly string[]} terms @param {"ti" | "tiab"} field */
function phraseQuery(terms, field) {
  return `(${terms.map((term) => `"${term}"[${field}]`).join(" OR ")})`;
}

/** @param {readonly string[]} terms */
function indicationQuery(terms) {
  if (terms.some((term) => /^(?:type 2 diabetes(?: mellitus)?|diabetes mellitus type 2|t2dm)$/.test(term))) {
    return {
      term: '("type 2 diabetes"[ti] OR "diabetes mellitus type 2"[ti] OR T2DM[ti])',
      allowedTitle: (/** @type {string} */ title) => /\b(?:type 2 diabetes|diabetes mellitus type 2|t2dm)\b/.test(searchText(title)),
    };
  }
  if (terms.some((term) => /\bher2 positive\b.*\b(?:metastatic|advanced) breast cancer\b/.test(term))) {
    return {
      term: '(("HER2 positive"[tiab] OR "human epidermal growth factor receptor 2 positive"[tiab] OR HER2[ti]) AND ("breast cancer"[ti] AND (advanced[ti] OR metastatic[ti])))',
      allowedTitle: (/** @type {string} */ title) => {
        const hasNegative = /\bher2\s*[-−–]\s*(?=\s|[:/),.]|$)|\bher2[\s-]*negative\b|\bher2[\s-]*low\b/i.test(title);
        return !hasNegative || /\bher2\s*\+|\bher2[\s-]*positive\b/i.test(title);
      },
    };
  }
  return { term: phraseQuery(terms, "tiab"), allowedTitle: () => true };
}

/** @param {AbortSignal} signal */
async function takeRequestSlot(signal) {
  for (;;) {
    signal.throwIfAborted();
    const now = Date.now();
    if (nextRequestAt <= now) {
      nextRequestAt = now + REQUEST_INTERVAL_MS;
      return;
    }
    await delay(nextRequestAt - now, undefined, { signal });
  }
}

/**
 * @param {"esearch.fcgi" | "esummary.fcgi"} path
 * @param {Record<string, string>} parameters
 * @param {typeof fetch} fetchImpl
 * @param {AbortSignal} signal
 */
async function pubMed(path, parameters, fetchImpl, signal) {
  if (fetchImpl === globalThis.fetch) await takeRequestSlot(signal);
  const url = new URL(path, EUTILS);
  url.search = new URLSearchParams({ db: "pubmed", retmode: "json", tool: "evimed_science", ...parameters }).toString();
  const response = await fetchImpl(url, { headers: { accept: "application/json" }, redirect: "error", signal });
  if (response.status === 429 && fetchImpl === globalThis.fetch) {
    const retryAfter = response.headers.get("retry-after") ?? "";
    const retryMs = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1_000 : Date.parse(retryAfter) - Date.now();
    const pauseMs = Number.isFinite(retryMs) ? Math.max(1_000, Math.min(retryMs, 60_000)) : 1_000;
    nextRequestAt = Math.max(nextRequestAt, Date.now() + pauseMs);
  }
  if (!response.ok) throw new Error(`PubMed returned HTTP ${response.status}`);
  const body = await response.text();
  if (Buffer.byteLength(body) > MAX_RESPONSE_BYTES) throw new Error("PubMed result exceeded its size limit");
  return JSON.parse(body);
}

/** @param {string} term @param {typeof fetch} fetchImpl @param {AbortSignal} signal */
async function searchPubMed(term, fetchImpl, signal) {
  const response = await pubMed("esearch.fcgi", {
    retmax: String(SEARCH_LIMIT), sort: "pub date", datetype: "pdat", reldate: "3650",
    term: `${term} AND (${DOCUMENT_QUERY})`,
  }, fetchImpl, signal);
  const items = response?.esearchresult?.idlist;
  if (!Array.isArray(items) || (response.esearchresult.errorlist?.fieldsnotfound?.length ?? 0) > 0) {
    throw new Error("PubMed search response was invalid");
  }
  return items.filter((/** @type {unknown} */ id) => typeof id === "string" && /^[1-9]\d{0,9}$/.test(id)).slice(0, SEARCH_LIMIT);
}

/** @param {string | undefined} input */
function publicationDate(input) {
  const match = /^(\d{4})(?: ([a-z]{3})(?: (\d{1,2}))?)?$/i.exec(input ?? "");
  if (!match) return null;
  const [, year, monthText, dayText] = match;
  const month = MONTHS.indexOf(monthText?.toLowerCase()) + 1;
  if (!month) return year;
  const monthDate = `${year}-${String(month).padStart(2, "0")}`;
  const day = Number(dayText);
  return day > 0 && day <= new Date(Date.UTC(Number(year), month, 0)).getUTCDate()
    ? `${monthDate}-${String(day).padStart(2, "0")}` : monthDate;
}

/** @param {unknown} value @param {number} limit */
function cleanDisplayText(value, limit) {
  return typeof value === "string" ? value.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim().slice(0, limit) : "";
}

/** @param {string} id @param {PubMedSummary | undefined} summary @param {"product" | "indication"} referenceScope
 * @returns {GuidelineReference | null} */
function guidelineReference(id, summary, referenceScope) {
  if (summary?.uid !== id) return null;
  const title = cleanDisplayText(summary.title, 450);
  const pubTypes = Array.isArray(summary.pubtype) ? summary.pubtype : [];
  if (!title || pubTypes.some((type) => EXCLUDED_TYPES.includes(type))) return null;
  const isConsensus = pubTypes.some((type) => type.startsWith("Consensus"))
    || (/\bconsensus\b/i.test(title) && /\b(?:statement|recommendations?|report|paper|expert)\b/i.test(title));
  const isGuideline = pubTypes.some((type) => DOCUMENT_TYPES.includes(type)) || /\b(?:clinical practice guidelines?|guideline update)\b/i.test(title);
  if (!isConsensus && !isGuideline) return null;
  const type = isConsensus ? "共识" : "指南";
  const date = publicationDate(summary.epubdate) ?? publicationDate(summary.pubdate);
  return {
    id: `pubmed-guideline:${id}`, articleId: null, title,
    source: cleanDisplayText(summary.fulljournalname, 160) || cleanDisplayText(summary.source, 160) || "PubMed",
    url: `https://pubmed.ncbi.nlm.nih.gov/${id}/`,
    date, dateKind: date ? "published" : null, region: null, agency: null,
    detail: `PubMed ${type}文献 · PMID ${id}。请查阅原文核对具体适用人群和建议。`,
    quote: null, kind: "guideline", referenceScope,
    eventLabel: referenceScope === "product" ? "药品与适应证检索" : "适应证文献",
  };
}

/**
 * Look up publication references by biomedical terms. PubMed search results do not determine
 * whether a guideline recommends a product, the applicable setting, or the strength of evidence.
 * @param {GuidelineIdentity} identity
 * @param {{ fetchImpl?: typeof fetch }} [options]
 * @returns {Promise<GuidelineLookupResult>}
 */
export async function lookupProductGuidelines({ product, indication, productTerms = [], indicationTerms = [] }, { fetchImpl = globalThis.fetch } = {}) {
  const drugs = searchTerms([product, ...productTerms]);
  const topics = searchTerms([indication, ...indicationTerms]);
  if (!topics.length) return { status: "unsupported", facts: [] };
  const topic = indicationQuery(topics);
  const signal = AbortSignal.timeout(LOOKUP_TIMEOUT_MS);
  const search = (/** @type {string} */ term) => searchPubMed(term, fetchImpl, signal).catch(() => null);
  const [productIds, indicationIds] = await Promise.all([
    drugs.length ? search(`${phraseQuery(drugs, "tiab")} AND ${topic.term}`) : [],
    search(topic.term),
  ]);
  const status = productIds && indicationIds ? "available" : "unavailable";
  const ids = [...new Set([...(productIds ?? []), ...(indicationIds ?? [])])];
  if (!ids.length) return { status, facts: [] };
  try {
    const response = await pubMed("esummary.fcgi", { id: ids.join(",") }, fetchImpl, signal);
    if (!Array.isArray(response?.result?.uids)) throw new Error("PubMed summary response was invalid");
    const seenTitles = new Set();
    const facts = [
      [productIds ?? [], "product", PRODUCT_LIMIT],
      [indicationIds ?? [], "indication", INDICATION_LIMIT],
    ].flatMap(([/** @type {string[]} */ groupIds, /** @type {"product" | "indication"} */ scope, /** @type {number} */ limit]) => {
      const group = [];
      for (const id of groupIds) {
        const fact = guidelineReference(id, response.result[id], scope);
        if (!fact || !topic.allowedTitle(fact.title)) continue;
        const key = searchText(fact.title);
        if (seenTitles.has(key)) continue;
        seenTitles.add(key);
        group.push(fact);
        if (group.length === limit) break;
      }
      return group;
    });
    return { status, facts };
  } catch {
    return { status: "unavailable", facts: [] };
  }
}
