/** @typedef {import("./evidenceZoneProducts.mjs").ProductSourceQuery} ProductSourceQuery */
/** @typedef {import("./evidenceZoneProducts.mjs").ProductFact} ProductFact */
/** @typedef {{ status: "available" | "unavailable" | "unsupported", facts: ProductFact[] }} SourceResult */
/** @typedef {{ guidelines: SourceResult, reimbursement: SourceResult }} ProductSources */

const MAX_CACHED = 200;
const MAX_PENDING = 6;
const SUCCESS_TTL_MS = 30 * 60 * 1000;
const EMPTY_TTL_MS = 5 * 60 * 1000;
const FAILURE_TTL_MS = 20_000;

/** @returns {SourceResult} */
const unavailable = () => ({ status: "unavailable", facts: [] });

/** @param {() => Promise<SourceResult> | SourceResult} read */
async function sourceResult(read) {
  try { return await read(); } catch { return unavailable(); }
}

/**
 * Only public source responses are shared. Authorization, curated evidence and reader-specific
 * records remain part of the calling zone read. The directory's date is evaluated on each request.
 * @param {{ guides?: (query: ProductSourceQuery) => Promise<SourceResult>,
 *   directory?: (query: ProductSourceQuery, now: Date) => SourceResult | Promise<SourceResult> }} [options]
 */
export function createEvidenceZoneProductSources({
  guides = async (query) => (await import("./evidenceZoneGuidelineLookup.mjs")).lookupProductGuidelines(query),
  directory = async (query, now) => (await import("./evidenceZoneReimbursementCatalog.mjs")).lookupProductReimbursement(query, { now }),
} = {}) {
  /** @type {Map<string, { at: number, result: SourceResult }>} */
  const cache = new Map();
  /** @type {Map<string, Promise<SourceResult>>} */
  const pending = new Map();

  /** @param {ProductSourceQuery} query @returns {Promise<SourceResult>} */
  async function remote(query) {
    const key = JSON.stringify([query.productTerms, query.indicationTerms]);
    const cached = cache.get(key);
    if (cached && cached.at > Date.now()) return cached.result;
    const running = pending.get(key);
    if (running) return running;
    if (pending.size >= MAX_PENDING) return unavailable();

    const request = sourceResult(() => guides(query))
      .then((result) => {
        const ttl = result.status === "unavailable" ? FAILURE_TTL_MS
          : result.facts.length ? SUCCESS_TTL_MS : EMPTY_TTL_MS;
        cache.delete(key);
        cache.set(key, { at: Date.now() + ttl, result });
        const oldest = cache.keys().next().value;
        if (cache.size > MAX_CACHED && oldest !== undefined) cache.delete(oldest);
        return result;
      }).finally(() => pending.delete(key));
    pending.set(key, request);
    return request;
  }

  /** @param {ProductSourceQuery} query @param {Date} now @returns {Promise<ProductSources>} */
  return async (query, now) => {
    const [guidelines, reimbursement] = await Promise.all([remote(query), sourceResult(() => directory(query, now))]);
    return { guidelines, reimbursement };
  };
}
