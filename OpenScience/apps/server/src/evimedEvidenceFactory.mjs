import { HttpError } from "./security.mjs";
import { openEvimedSearchReference, sealEvimedSearchReference } from "./evimedSessionCredentials.mjs";

const REFERENCE_CATEGORY = "evidence-factory-review";
const PAGE_KEYS = new Set(["data", "list", "records", "rows", "contentReviews", "pendingList"]);
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const identifier = value => typeof value === "string" && value.trim() && value.length <= 512 ? value.trim()
  : typeof value === "number" && Number.isSafeInteger(value) ? String(value) : "";
const stale = () => new HttpError(409, "evimed_evidence_factory_review_expired", "Refresh the pending review before continuing.");

/** Issue only references to rows returned by this account's pending-review endpoint.
 * @param {any} config @param {any} session @param {any} value @returns {any} */
export function evidenceFactoryReviewReferences(config, session, value) {
  if (Array.isArray(value)) return value.map(row => {
    if (!object(row)) return row;
    const infoId = identifier(row.infoId || row.evidenceInfoId || row.id);
    const cardId = identifier(row.evidenceId || row.dataId || row.cardId || row.id || infoId);
    const reviewUserId = identifier(row.reviewUserId);
    const { reviewRef: _untrusted, ...item } = row;
    if (!infoId || !cardId || Number(row.infoStatus) === 3) return item;
    const reviewRef = sealEvimedSearchReference(config, session, REFERENCE_CATEGORY, { infoId, cardId, reviewUserId });
    return reviewRef ? { ...item, reviewRef } : item;
  });
  if (!object(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key,
    PAGE_KEYS.has(key) ? evidenceFactoryReviewReferences(config, session, child) : child]));
}

/** A browser cannot substitute a different reviewer or card, including across login sessions.
 * @param {any} config @param {any} session @param {string} operation @param {Record<string,any>} input */
export function assertEvidenceFactoryReview(config, session, operation, input) {
  const scope = openEvimedSearchReference(config, session, REFERENCE_CATEGORY, input.reviewRef);
  if (!scope || (operation === "process-review"
    ? !scope.reviewUserId || scope.infoId !== input.infoId || scope.reviewUserId !== input.reviewUserId
    : scope.cardId !== input.card_id)) throw stale();
}

/** This second provider is explicitly configured by the operator, never supplied by a browser.
 * @param {any} config */
export function evidenceFactoryEndpoint(config) {
  let base;
  try { base = new URL(String(config.evimedEvidenceFactoryApiBaseUrl ?? "")); } catch { /* Unconfigured is unavailable. */ }
  if (!base || !["https:", "http:"].includes(base.protocol) || base.username || base.password || base.search || base.hash
    || (config.production && base.protocol !== "https:")) {
    throw new HttpError(503, "evimed_evidence_factory_unavailable", "Evidence regeneration is not configured on this deployment.");
  }
  base.pathname = `${base.pathname.replace(/\/+$/, "")}/`;
  return new URL("process-batch", base);
}

/** Keep Python's accepted-task contract separate from the Java account response envelope.
 * @param {import('./evimedSearchService.mjs').EvimedSearchService} account @param {any} req @param {any} res
 * @param {any} session @param {{card_id:string,evidence_focus:string}} input @param {number} deadline */
export async function regenerateEvidenceCard(account, req, res, session, input, deadline) {
  const url = evidenceFactoryEndpoint(account.config);
  await account.confirmSession(req, res, session);
  const remaining = deadline - Date.now();
  const timeout = () => new HttpError(504, "evimed_evidence_factory_timeout", "The evidence regeneration request timed out.");
  const failed = () => new HttpError(502, "evimed_evidence_factory_failed", "The evidence regeneration request was refused.");
  if (remaining <= 0) throw timeout();
  const signal = AbortSignal.timeout(remaining);
  let response;
  try {
    response = await account.fetch(url, {
      method: "POST", redirect: "error", signal,
      headers: { accept: "application/json", "content-type": "application/json", client: "pc", token: session.credential },
      body: JSON.stringify({ card_id: input.card_id, evidence_focus: input.evidence_focus }),
    });
  } catch { throw signal.aborted ? timeout() : failed(); }
  const expired = async () => {
    await account.confirmSession(req, res, session);
    await account.store.clearEvimedSearchCredential(req);
    throw new HttpError(403, "evimed_search_credential_expired", "The account authorization expired. Sign in again.");
  };
  if (response.status === 401) return expired();
  if (response.status === 403) throw new HttpError(403, "evimed_search_forbidden", "This account cannot regenerate the evidence card.");
  if (response.status === 429) throw new HttpError(429, "evimed_search_rate_limited", "The evidence service rate limit was reached.");
  if (!response.ok) throw failed();
  let answer;
  try {
    const chunks = []; let length = 0;
    for await (const chunk of response.body ?? []) {
      length += chunk.length;
      if (length > 64 * 1024) throw failed();
      chunks.push(Buffer.from(chunk));
    }
    answer = !length && [202, 204].includes(response.status) ? {} : JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch { throw signal.aborted ? timeout() : failed(); }
  if (!object(answer)) throw failed();
  if (String(answer.code) === "401") return expired();
  if (String(answer.code) === "403") throw new HttpError(403, "evimed_search_forbidden", "This account cannot regenerate the evidence card.");
  if ((answer.code != null && !["0", "200", "202"].includes(String(answer.code))) || answer.success === false
    || ["error", "failed"].includes(String(answer.status).toLowerCase())) throw failed();
  await account.confirmSession(req, res, session);
  // Provider task bodies and credentials never need to reach the reviewer.
  return { accepted: true };
}
