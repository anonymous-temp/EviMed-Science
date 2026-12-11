import { randomBytes } from "node:crypto";
import { GEO_PLACEMENT_LABELS_ZH, parseGeoActionKey, stripGeoClaimReferences } from "@evimed/domain";
import { HttpError } from "./security.mjs";
import { dnsKey, geoMediaProofProblem, registrableDomain } from "./geoDomains.mjs";
export { registrableDomain } from "./geoDomains.mjs";
import { APPEAL_REASONS, MEDIA_FIELD_TYPES, MEDIA_TYPES, mediaMarketConfigured } from "./mediaMarketClient.mjs";
import { compareProtectedSpans, extractProtectedSpans, htmlToText, markdownToHtml, sha256Hex, splitLeadingTitle } from "./geoMarketText.mjs";
import { budgetStopped, dailyReserved, projectMoney, sendInFlight } from "./geoMarketStore.mjs";
import { GEO_ORDER_ARTICLE_LIVE_STATES } from "./geoPersistence.mjs";
import { geoAudienceAllows } from "./geoService.mjs";
import { recordUnknownOrderAnnouncement, recordUnknownOrderRecheck, setOldestUnknownOrderAge } from "./consistencyMetrics.mjs";

export { projectMoney };

/**
 * 「循证 GEO」 distribution: the media marketplace loop (build spec §5, §7).
 * The AI may propose; this module places orders, and only under rules written
 * here in code (ruling 7: money is code, never the model).
 *
 * The loop, one tick function per step (the worker calls them; each is
 * `(deps) => Promise<counts>`):
 *
 *   tickCatalogue  sync both catalogues, name the categories, derive each
 *                  outlet's domain from its case link and verify it by reading
 *                  the case page (resolves, and stays on that domain)
 *   tickOrders     plan placements for publishable articles within budget,
 *                  reserve price × 1.10, send each exactly once
 *   tickPoll       read the vendor's status of every open order, map it, and
 *                  release a refund only when is_refund=1 and the balance moved
 *   tickVerify     at +1 h, +24 h, +48 h after publication read the page and
 *                  compare its protected spans with what was sent; settle when
 *                  it matches, appeal when it does not
 *   tickReconcile  our orders ↔ the vendor's order info ↔ the balance, daily;
 *                  an identity break stops new orders and alerts an operator
 *   tickTopups     request a top-up when the balance falls under three days of
 *                  projected spend, never above the operator's cap
 *
 * Money, in the project's ledger (`available = budget − reserved − settled +
 * refunded`):
 *   reserve  at submit: price × 1.10 (the vendor settles "at the actual price")
 *   settle   at verified: the vendor's final price, and the rest of the
 *            reserve released in the same write; above the reserve → problem,
 *            never paid automatically
 *   release  a reserve given back: send refused or never left this host, a
 *            refund confirmed before settlement, the remainder at settlement
 *   refund   money the vendor returned after settlement
 * so `reserved = Σreserve − Σrelease − Σsettle`.
 *
 * The vendor's balance is checked against the same flows: from the last
 * reconciliation's anchor, expected = anchor − orders accepted (charged) +
 * refunds confirmed + top-ups confirmed ± adjustments. A refund flag is
 * believed when the balance holds that much more than expected; a residual
 * the open orders cannot explain is an identity break. The vendor's charge
 * point is taken to be `send` (prepaid balance) — a question for the vendor.
 *
 * Hidden knowledge:
 * - No idempotency key and no order listing: a send whose outcome is unknown
 *   leaves the order `unknown` for an operator, and blocks that outlet (for
 *   every project — it is one account) until resolved. It is never resent.
 *   Any failure once an answer exists is unknown; only the vendor's own
 *   refusal, a connection that never opened, or a request this client would
 *   not build is "not created".
 * - The reserve and the send's start are one write (`reserveForSend`),
 *   checked against the budget and the day's cap inside it: a cancel or a
 *   second placer meets a planned order or one in flight, never a reserve it
 *   could still move, and nothing can fail between holding money and marking
 *   the send. An in-flight send is declared unknown only after the client's
 *   send deadline plus a margin; if the vendor's answer comes back to an order
 *   that moved meanwhile, its order number is written into the history first.
 * - A pause and a budget of zero stop the project's sending, and the stop reaches an order whose money is already held: the reserve is
 *   refused for a project that is not active or whose budget is nothing, and a look just before the vendor is asked releases a reserve
 *   made a moment before the pause or the stop landed (the plan waits). What is already placed — sent, accepted, published — runs its
 *   course; neither a pause nor a zero budget recalls it (`cancelOrder` is the owner's, before the outlet accepts).
 * - Placing runs under the project's lock (a second tick skips the project),
 *   only for owners the module is still open to, and an article holds one
 *   live order at most — the database refuses a second.
 * - Money that may have arrived (requested top-ups, refunds) is taken as
 *   arrived only when the balance cannot be explained without it
 *   (`certainArrivals`): a paid top-up is never mistaken for a refund, nor a
 *   refund for a top-up. Top-ups are confirmed first.
 * - An outlet admitted once is re-checked at send time: articles get withdrawn
 *   or a safety finding opens, outlets change price or get blacklisted.
 * - The blacklist rules and remark flags below are closed patterns over the
 *   vendor's own boilerplate remarks, kept as a data table with ids so each
 *   exclusion names its rule (plan §7.1). They exclude outlets; they never
 *   judge an article's prose.
 *
 * @module geoMarket
 */

/** Every constant the market enforces; the plan's numbers, in one place. */
export const MARKET_RULES = Object.freeze({
  reserveMargin: 0.10,
  autoSelectMaxPriceCny: 2_000,
  sameDomainMaxPerWindow: 2,
  sameDomainWindowDays: 30,
  unacceptedWindowHours: 24,
  unpublishedWindowDays: 10,
  autoConfirmHours: 72,
  verifyCheckpointsHours: Object.freeze([1, 24, 48]),
  afterSaleDays: 35,
  lowWaterDays: 3,
  targetWaterDays: 14,
  refundEscalationDays: 3,
  domainRecheckDays: 30,
  domainChecksPerSync: 60,
  catalogPageSize: 100,
  catalogMaxPages: 2_000,
  sendsPerTick: 10,
  verifyPerTick: 20,
  // Projects read at a time: a tick pages through every project it serves, and a page is what one read returns.
  projectsPerPage: 50,
  placementsPerArticle: 1,
  maxFailedPlacementsPerArticle: 3,
  coveragePriceBandCny: Object.freeze([55, 130]),
  epsilonCny: 0.01,
  pageReadTimeoutMs: 60_000,
  categoryCacheMs: 24 * 3_600_000,
  // A send marked started is only declared `unknown` once the client's own
  // send deadline has passed by this much: another process may still be
  // waiting for the vendor's answer.
  sendRecoveryMarginMs: 120_000,
  // A reserve that never reached a send (the process died between them in an
  // older build) is released after this long.
  stalledReserveMs: 10 * 60_000,
  // Pending arrivals (requested top-ups, refunds) explained exactly by
  // enumeration up to this many; beyond it only "everything arrived" counts.
  arrivalsExactMax: 16,
  // The largest body the client will send (mediaMarketClient MAX_CONTENT_BYTES).
  contentMaxBytes: 512 * 1024,
});

/** The vendor's order status → our state. A status not here is never guessed. */
export const VENDOR_STATUS_MAP = Object.freeze({
  version: "open-platform-api-2026-09-25",
  map: Object.freeze({ 0: "submitted", 1: "accepted", 2: "published", 4: "rejected", 9: "problem" }),
});

/** Every move an order may make; `transition` refuses any other. */
export const ORDER_TRANSITIONS = Object.freeze({
  planned: Object.freeze(["reserved", "cancelled"]),
  // → planned: the send provably never left this host (refused connection,
  // rate limit, a key file gone); the reserve is released and it goes again.
  reserved: Object.freeze(["submitted", "unknown", "cancelled", "planned"]),
  submitted: Object.freeze(["accepted", "published", "rejected", "cancelled", "problem", "refunded"]),
  accepted: Object.freeze(["published", "rejected", "problem", "refunded"]),
  published: Object.freeze(["verified", "problem", "refunded"]),
  verified: Object.freeze(["settled", "problem", "refunded"]),
  settled: Object.freeze(["problem", "refunded"]),
  unknown: Object.freeze(["submitted", "cancelled"]),
  rejected: Object.freeze(["refunded", "problem", "lost"]),
  cancelled: Object.freeze(["refunded", "problem", "lost"]),
  problem: Object.freeze(["verified", "refunded", "lost"]),
  refunded: Object.freeze([]),
  lost: Object.freeze([]),
});

/**
 * A plan the platform withdrew before anything was reserved for it (its
 * outlet or its article stopped qualifying): no attempt was made, so it
 * neither counts against the article nor excludes its outlet. A plan the user
 * cancelled (撤单) is an attempt: that outlet is not chosen for the article
 * again — to stop the article, the user withdraws it (撤回).
 * @param {any} order
 */
function neverAttempted(order) {
  return order.state === "cancelled" && !order.vendorOrderNid && !order.bodySha256 && String(order.stateReason ?? "").startsWith("plan_withdrawn:");
}

/** Orders that still stand for their article (a new placement waits for them). */
/**
 * The states in which an order still stands for its article, as the planner reads them: the database's one-live-order-per-article set
 * (`GEO_ORDER_ARTICLE_LIVE_STATES`, the partial unique index) and `problem`. The planner holds back a new order while one is a problem
 * (it may still be up); the index does not, so a rejected or cancelled order the vendor later reports on can move into `problem` beside
 * a newer live one. One constant, and the difference is exactly `problem` (E7 C-22).
 */
const LIVE_STATES = Object.freeze([...GEO_ORDER_ARTICLE_LIVE_STATES, "problem"]);
/** Orders that count against the same-domain cap. */
const DOMAIN_CAP_STATES = Object.freeze(["planned", "reserved", "submitted", "accepted", "published", "verified", "settled", "unknown", "problem", "lost"]);
/** Orders whose vendor status is still worth reading. */
const POLL_STATES = Object.freeze(["submitted", "accepted", "published", "verified", "settled", "problem", "rejected", "cancelled"]);
/** Problem reasons a later passing check may clear. */
const VERIFICATION_PROBLEMS = new Set(["text_changed", "domain_mismatch", "unreachable"]);

/**
 * Exclusion rules over the vendor's catalogue text (title, remarks, category
 * names). Each is a closed pattern the vendor's boilerplate uses.
 */
export const MARKET_BLACKLIST_RULES = Object.freeze([
  // 「医疗不发」「医疗金融不发」「处方药等内容不发」: the outlet refuses medical content.
  Object.freeze({ id: "refuses_medical", fields: Object.freeze(["remarks", "categories"]),
    pattern: /(?:医疗|医药|药品|处方药)[^，。；,;！!]{0,8}不(?:发|接|收|做)|不(?:发|接|收|做)[^，。；,;！!]{0,6}(?:医疗|医药|药品|处方药)/u }),
  // 「(医疗排名)」 slots hosted on user communities.
  Object.freeze({ id: "community_ranking_slot", fields: Object.freeze(["title", "remarks"]), pattern: /[（(]\s*医疗排名\s*[)）]|医疗排名类/u }),
  // 「可带网址、二维码任何联系方式」: evidence articles never carry contact details, and an outlet that invites them is a marketing slot.
  Object.freeze({ id: "contact_allowed", fields: Object.freeze(["remarks"]),
    pattern: /(?:可|能|允许)(?:带|留|放|加)[^，。；,;]{0,12}(?:联系方式|二维码|电话|微信|网址)/u }),
]);

/** Remark patterns recorded as outlet flags (they inform the score, they exclude nothing). */
const REMARK_FLAGS = Object.freeze({
  silentEdits: /(?:修改|改稿|改动|删改)[^，。；,;]{0,4}不通知|修改严重/u,
  indexingPromise: /包收录/u,
  indexingDisclaimed: /收录不包|不包收录/u,
  weekendYes: /(?:周末|节假日)[^，。；,;]{0,4}(?:可|正常)/u,
  weekendNo: /(?:周末|节假日)[^，。；,;]{0,4}不(?:发|出)/u,
  linkMonth: /(?:链接|时效)[^，。；,;]{0,6}(?:一个月|1个月|30天)/u,
});

/** Category names meaning a medical or health channel, and news-source indexing (closed vocabularies). */
const MEDICAL_CATEGORY_WORDS = Object.freeze(["健康", "医疗", "医药", "医学", "养生"]);
const NEWS_SOURCE_CATEGORY_WORDS = Object.freeze(["新闻源", "百度新闻", "资讯源"]);

/** @param {string} status @param {string} code @param {string} message */
function marketFailure(status, code, message) {
  return new HttpError(Number(status), code, message);
}

const round2 = (/** @type {number} */ value) => Math.round(value * 100) / 100;
const mediaKey = (/** @type {string} */ mediaType, /** @type {string} */ resourceId) => `${mediaType}:${resourceId}`;

/** The reserve an order of this price holds. @param {number} priceCny */
export function reserveFor(priceCny) {
  return round2(priceCny * (1 + MARKET_RULES.reserveMargin));
}

/** @param {string | null | undefined} url */
function hostOf(url) {
  try { return url ? new URL(url).hostname.toLowerCase() : null; } catch { return null; }
}

// ------------------------------------------------------------------ time

/** @param {Date} date @param {string} timeZone */
function zonedParts(date, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(date).map((part) => [part.type, part.value]));
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), hour: Number(parts.hour), minute: Number(parts.minute), second: Number(parts.second) };
}

/** The calendar day `date` falls on in `timeZone`, as YYYY-MM-DD. @param {Date} date @param {string} timeZone */
export function zonedDay(date, timeZone) {
  const { year, month, day } = zonedParts(date, timeZone);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** The instant a zoned day starts. @param {Date} date @param {string} timeZone */
export function zonedDayStart(date, timeZone) {
  const { hour, minute, second } = zonedParts(date, timeZone);
  const elapsed = ((hour * 60 + minute) * 60 + second) * 1000 + date.getUTCMilliseconds();
  return new Date(date.getTime() - elapsed);
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// ---------------------------------------------------------------- context

/**
 * @typedef {object} MarketDeps
 * @property {any} store a `GeoMarketStore` (or its double)
 * @property {any} [judgeService]
 * @property {() => Promise<{ userId: string, projectId: string }>} [catalogueJudgeContext] the platform catalogue owner, resolved from a real internal project
 * @property {any} [market] a `MediaMarketClient`; absent or unconfigured = no network call
 * @property {{ read: (url: string, options?: { signal?: AbortSignal }) => Promise<{ receipt: any, text: string }> } | null} [webReader]
 * @property {(article: any, project: any) => Promise<{ title?: string, markdown?: string, html?: string, sourceDigest?:string }>} [articleBody]
 *   the article's reviewed body (the file behind `articles.path`)
 * @property {(article: any, project: any) => Promise<string | null>} [gradedSha256] the sha256 the delivery gate graded the article's file at
 *   (from the receipt of its run); null when that cannot be said. A send holds to it: the bytes sent are the bytes judged (M-10).
 * @property {(event: Record<string, any>) => Promise<unknown> | unknown} [notify] a user-facing notice (the safety kind)
 * @property {(event: Record<string, any>) => Promise<unknown> | unknown} [alertOperator] an operator alert (money, balance, unknown orders)
 * @property {Record<string, any>} [config] the server's config: `geoEnabled`, `geoAudience`, `operatorUsers`,
 *   `geoPreviewUsers` (who may still be placed for) and `mediaMarketBalanceCapCny`
 * @property {(userId: string) => Promise<{ id: string } | null> | { id: string } | null} [userById] the account record;
 *   null = the owner is gone and nothing more is placed for the project
 * @property {() => Date} [now]
 * @property {string} [timeZone] default Asia/Shanghai
 * @property {(project: any) => Promise<{ skippedArticleIds?: Set<string>, preferredByArticle?: Map<string, string[]> }>} [placementChoices]
 *   what a person's choices do to the plan, as the project's derived actions say it (`geoChoiceEffects`): the articles of actions
 *   they set aside are not planned for, and the outlet they sent an action to ranks first among the admitted. Absent, nothing is chosen.
 */

/** @param {MarketDeps} deps */
function context(deps) {
  if (!deps?.store) throw new TypeError("The market needs its store.");
  const clock = deps.now ?? (() => new Date());
  return {
    store: deps.store,
    market: deps.market ?? null,
    configured: deps.market?.configured === true,
    webReader: deps.webReader ?? null,
    articleBody: deps.articleBody ?? null,
    gradedSha256: deps.gradedSha256 ?? null,
    userById: deps.userById ?? null,
    placementChoices: deps.placementChoices ?? null,
    notify: deps.notify ?? null,
    alertOperator: deps.alertOperator ?? null,
    config: deps.config ?? {},
    timeZone: deps.timeZone ?? "Asia/Shanghai",
    now: () => new Date(clock().getTime()),
  };
}

/** A hook that must never take the loop down with it. @param {Function | null} hook @param {Record<string, any>} event */
async function fire(hook, event) {
  if (!hook) return false;
  try { await hook(event); return true; } catch { return false; }
}

/**
 * Every project with a budget, oldest first, a page at a time (the store caps one read at 500).
 * @param {any} store @param {{ activeOnly?: boolean }} [options]
 */
async function listAllBudgetedProjects(store, { activeOnly = true } = {}) {
  const projects = [];
  for (let offset = 0; ; offset += 500) {
    const page = await store.listBudgetedProjects(500, { activeOnly, offset });
    projects.push(...page);
    if (page.length < 500) break;
  }
  return projects;
}

/**
 * Move an order, refusing a move the table does not allow (a programming
 * error, not a runtime condition). `null` when another writer moved it first.
 * @param {ReturnType<typeof context>} ctx @param {any} order @param {string} to
 * @param {{ detail?: Record<string, any>, patch?: Record<string, any>, ledger?: Array<Record<string, any>> }} [change]
 */
async function transition(ctx, order, to, { detail = {}, patch = {}, ledger = [] } = {}) {
  const allowed = ORDER_TRANSITIONS[/** @type {keyof typeof ORDER_TRANSITIONS} */ (order.state)] ?? [];
  if (!allowed.includes(to)) throw new Error(`An order may not move from ${order.state} to ${to}.`);
  try {
    return await ctx.store.transitionOrder(order.id, {
      from: [order.state], to, at: ctx.now().toISOString(), detail, patch,
      ledger: ledger.map((row) => ({ ...row, userId: order.userId, geoProjectId: order.geoProjectId })),
    });
  } catch (error) {
    // A move into a live state while another order of the same article is live (a problem order the vendor reports on after its
    // article was placed again): the database refuses it. It used to throw out of the tick and leave the order unresolvable (E7
    // C-22); now the order stays where it was, the refusal is in its history, and the operators are told once — they settle it as lost
    // or refunded, which the index allows.
    if (/** @type {any} */ (error)?.code !== "geo_order_article_live") throw error;
    await ctx.store.annotateOrder(order.id, { at: ctx.now().toISOString(), detail: { phase: "move_refused_article_live", to, from: order.state } }).catch(() => null);
    await fire(ctx.alertOperator, { type: "order_article_conflict", orderId: order.id, amountCny: order.priceCny ?? null,
      idempotencyKey: `geo:order:${order.id}:article_live:${to}` });
    return null;
  }
}

/** The reserve an order still holds by its state (what the ledger must agree with). @param {any} order */
function heldReserve(order) {
  switch (order.state) {
    case "reserved": case "submitted": case "accepted": case "published": case "verified": case "unknown": case "rejected":
      return order.reserveCny ?? 0;
    case "problem":
      return order.settledCny == null ? order.reserveCny ?? 0 : 0;
    case "cancelled":
      return order.vendorOrderNid ? order.reserveCny ?? 0 : 0;
    default:
      return 0;
  }
}

// ------------------------------------------------------ catalogue parsing

/**
 * What an outlet's own text says: the blacklist verdict and the flags. The
 * main category (`field_1`, 「媒体分类」) decides whether it is a medical
 * channel; any category may say it is a news source.
 * @param {{ title: string, remarks: string, mainCategoryTitles: string[], categoryTitles: string[] }} text
 */
export function catalogueVerdict({ title, remarks, mainCategoryTitles, categoryTitles }) {
  const fields = { title: String(title ?? ""), remarks: String(remarks ?? ""), categories: categoryTitles.join(" ") };
  const rule = MARKET_BLACKLIST_RULES.find((candidate) => candidate.fields.some((field) => candidate.pattern.test(fields[/** @type {keyof typeof fields} */ (field)])));
  const both = `${fields.title} ${fields.remarks}`;
  const weekend = REMARK_FLAGS.weekendNo.test(both) ? false : REMARK_FLAGS.weekendYes.test(both) ? true : null;
  return {
    blacklisted: Boolean(rule),
    blacklistReason: rule?.id ?? null,
    flags: {
      silentEdits: REMARK_FLAGS.silentEdits.test(both),
      indexingPromise: REMARK_FLAGS.indexingPromise.test(both) && !REMARK_FLAGS.indexingDisclaimed.test(both),
      linkDays: REMARK_FLAGS.linkMonth.test(both) ? 30 : null,
      weekend,
      medicalRefused: rule?.id === "refuses_medical",
      contactAllowed: rule?.id === "contact_allowed",
      medicalCategory: mainCategoryTitles.some((name) => MEDICAL_CATEGORY_WORDS.some((word) => name.includes(word))),
      newsSourceCategory: categoryTitles.some((name) => NEWS_SOURCE_CATEGORY_WORDS.some((word) => name.includes(word))),
    },
  };
}

/**
 * One catalogue row as the platform stores it.
 * @param {ReturnType<typeof import("./mediaMarketClient.mjs").normalizeMediaRow> & {}} raw
 * @param {"website" | "wemedia"} mediaType
 * @param {Map<string, Map<string, string>>} categories field type → id → title
 * @param {any | undefined} existing the stored row, if any
 * @param {string} syncedAt
 */
export function catalogueRow(raw, mediaType, categories, existing, syncedAt) {
  /** @type {Record<string, { ids: string[], titles: string[] }>} */
  const fields = {};
  const titles = [];
  for (const field of MEDIA_FIELD_TYPES) {
    const ids = raw.fields[field] ?? [];
    if (!ids.length) continue;
    const named = ids.map((id) => categories.get(field)?.get(id) ?? null).filter((name) => typeof name === "string");
    fields[field] = { ids, titles: named };
    titles.push(...named);
  }
  const verdict = catalogueVerdict({ title: raw.title, remarks: raw.remarks, mainCategoryTitles: fields.field_1?.titles ?? [], categoryTitles: titles });
  const host = hostOf(raw.caseLink);
  const domain = registrableDomain(host);
  const learnedBlacklist = Number(existing?.flags?.editIncidents ?? 0) >= 3;
  const priceHistory = [...(existing?.priceHistory ?? [])];
  if (existing && existing.priceCny !== raw.priceCny) {
    priceHistory.push({ at: syncedAt, from: existing.priceCny, to: raw.priceCny });
  }
  return {
    resourceId: raw.resourceId,
    mediaType,
    name: raw.title,
    domain,
    // A new domain is unverified until its case page is read again.
    domainVerified: existing && existing.domain === domain ? existing.domainVerified : null,
    icpOwner: existing?.icpOwner ?? null,
    fields,
    priceCny: raw.priceCny,
    publishRate: raw.publishRate,
    publishSeconds: raw.publishSeconds,
    remarks: raw.remarks,
    caseLink: raw.caseLink,
    flags: { ...verdict.flags, host, categories: titles.slice(0, 30), pcWeight: raw.pcWeight, wapWeight: raw.wapWeight },
    available: raw.available,
    blacklisted: verdict.blacklisted || learnedBlacklist,
    blacklistReason: verdict.blacklistReason ?? (learnedBlacklist ? "repeated_text_changes" : null),
    priceHistory: priceHistory.slice(-50),
    syncedAt,
  };
}

// --------------------------------------------------------------- admission

/**
 * Why an article may not be placed at all (empty = it may).
 * @param {any} article
 */
export function articleProblems(article) {
  const problems = [];
  if (!article) return ["article_missing"];
  if (!["publishable", "placed", "published"].includes(article.status)) problems.push("article_not_publishable");
  if (article.isControl) problems.push("control_group_article");
  if (article.safety !== "clear" && article.safety !== "released") problems.push(article.safety === "open" ? "safety_open" : "safety_unreviewed");
  if (article.gate === "failed") problems.push("gate_failed");
  if (!/^[a-f0-9]{64}$/.test(String(article.contentSha256 ?? ""))) problems.push("article_unhashed");
  if (article.layer === "card") problems.push("owned_layer_only");
  // The run said the brand publishes it itself (an owned platform): it is not bought a placement in somebody else's outlet. An
  // article with no channel, or `media_market`, is what the market places, as before.
  if (article.channel && article.channel !== "media_market") problems.push("owned_channel_article");
  return problems;
}

/**
 * Why an outlet may not carry an article (empty = admitted): the three
 * conditions, the blacklist, the price cap, the same-domain cap, an unknown
 * order on the outlet.
 *
 * The three conditions are the project's own checks, recorded on its source
 * table by the strategy run — ICP holder matches, indexed as news, a medical
 * vertical — and all three must hold (the method's 「与关系」). A condition
 * nobody checked is not a condition met (G3, 2026-09-26: 963 sources, none
 * checked, and the vendor's category label stood in for our check): the
 * vendor's own category says only what the vendor files the outlet under.
 * @param {any} media
 * @param {{ source?: any, domainCount?: number, outletBlocked?: boolean }} context
 */
export function outletProblems(media, { source = null, domainCount = 0, outletBlocked = false } = {}) {
  const problems = [];
  if (!media.available) problems.push("media_unavailable");
  if (media.blacklisted) problems.push(`blacklisted:${media.blacklistReason ?? "rule"}`);
  if (media.flags?.medicalRefused) problems.push("refuses_medical");
  if (media.priceCny == null) problems.push("price_unknown");
  else if (media.priceCny > MARKET_RULES.autoSelectMaxPriceCny) problems.push("price_above_auto_cap");
  if (!media.domain) problems.push("domain_unknown");
  else if (media.domainVerified !== true) problems.push("domain_unverified");
  if (!currentDomainProof(media)) problems.push("domain_proof_invalid");
  if (source?.impostor || source?.blacklistReason) problems.push("impostor");
  const condition = (/** @type {unknown} */ value, /** @type {string} */ failed, /** @type {string} */ unchecked) => {
    if (value === false) problems.push(failed);
    else if (value !== true) problems.push(unchecked);
  };
  condition(source?.icpMatches, "icp_mismatch", "icp_unchecked");
  condition(source?.newsIndexed, "not_news_indexed", "news_unchecked");
  condition(source?.medicalVertical, "not_medical", "medical_unchecked");
  if (domainCount >= MARKET_RULES.sameDomainMaxPerWindow) problems.push("domain_cap_reached");
  if (outletBlocked) problems.push("outlet_unknown_order");
  return problems;
}

/** Historical flags are evidence only when both recorded hosts still share the stored PSL registrable domain. */
function currentDomainProof(media) {
  return geoMediaProofProblem(media) === null;
}

/** An article layer's price fit, 0–1. @param {string | null} layer @param {number} price */
function layerFit(layer, price) {
  const [low, high] = MARKET_RULES.coveragePriceBandCny;
  if (layer === "deep") return price >= 300 ? 1 : price >= high ? 0.6 : 0.3;
  if (price >= low && price <= high) return 1;
  if (price >= 20 && price <= 300) return 0.6;
  return 0.2;
}

/**
 * An admitted outlet's score for one article: cited by the project's engines
 * (our own outcomes, then the project's source table), layer fit, price,
 * publish rate and speed, less what we observed going wrong.
 * @param {any} media
 * @param {{ article: any, engines: string[], outcomes: Array<{ engine: string, placed: number, cited: number }>, source?: any }} input
 */
export function scoreOutlet(media, { article, engines, outcomes, source = null }) {
  const wanted = new Set(engines);
  let placed = 0;
  let cited = 0;
  for (const row of outcomes) {
    if (!wanted.has(row.engine)) continue;
    placed += row.placed;
    cited += row.cited;
  }
  const outcomeRate = placed ? Math.min(1, cited / (placed + 1)) : 0;
  let sourceCited = 0;
  for (const [engine, pools] of Object.entries(source?.cited ?? {})) {
    if (!wanted.has(engine) || !pools || typeof pools !== "object") continue;
    for (const count of Object.values(pools)) sourceCited += Number(count) || 0;
  }
  const citedScore = 0.6 * outcomeRate + 0.4 * Math.min(1, sourceCited / 10);
  const price = Number(media.priceCny ?? MARKET_RULES.autoSelectMaxPriceCny);
  const priceScore = Math.max(0, 1 - price / MARKET_RULES.autoSelectMaxPriceCny);
  const publishRate = media.publishRate == null ? 0.5 : Math.min(1, media.publishRate / 100);
  const speed = media.publishSeconds == null ? 0.5 : 1 / (1 + media.publishSeconds / 86_400);
  const penalty = 0.15 * Number(media.flags?.editIncidents ?? 0) + (media.flags?.silentEdits ? 0.05 : 0);
  return round2(1000 * (0.40 * citedScore + 0.20 * layerFit(article?.layer ?? null, price) + 0.15 * priceScore
    + 0.15 * publishRate + 0.10 * speed - penalty)) / 1000;
}

// ------------------------------------------------------------ the ranking

/** A name or an address as it is compared: lower case, no `www.`. @param {unknown} value */
const bareName = (value) => dnsKey(value);

/** Whether an outlet is one of the named ones: by its domain, its page host or its name. @param {Set<string>} names @param {any} media */
function outletNamed(names, media) {
  if (!names.size) return false;
  return [media.domain, media.flags?.host, media.name].some((value) => value && names.has(bareName(value)));
}

/** A person's source choice is a domain, not the outlet's display name. */
function outletUserDomainNamed(names, media) {
  if (!names.size) return false;
  if (media.domain && names.has(bareName(media.domain))) return true;
  const host=bareName(media.flags?.host), checked=bareName(media.flags?.domainFinalHost);
  return Boolean(host && media.domainVerified===true && media.flags?.domainCheck==='ok' && host===checked
    && registrableDomain(host)===bareName(media.domain) && names.has(host));
}

/** Extra catalogue rows do not participate until their domain check is current. */
function supplementalDomainFresh(media, nowMs) {
  const checked=Date.parse(String(media.flags?.domainCheckedAt ?? ''));
  return media.domainVerified===true && media.flags?.domainCheck==='ok' && Number.isFinite(checked)
    && checked<=nowMs && checked>=nowMs-MARKET_RULES.domainRecheckDays*DAY;
}

/**
 * The outlets the plan may place from: on offer, not blacklisted, not refusing medical text, a verified domain, priced at most the
 * automatic cap. The rest of the admission (the three conditions, the same-domain cap, an unknown order on the outlet) is
 * {@link outletProblems}, which needs the article's project.
 * @param {any[]} candidates
 */
export function placeableOutlets(candidates) {
  return candidates.filter((media) => media.available && !media.blacklisted && !media.flags?.medicalRefused
    && currentDomainProof(media) && media.priceCny != null && media.priceCny <= MARKET_RULES.autoSelectMaxPriceCny);
}

/**
 * The admitted outlets for one article, best first: the one ranking the plan places by and the page shows beside an action — a
 * function, so what is recommended and what is ordered cannot differ. A second article on a domain the project already used counts
 * about half (the owner's reference: 第二篇只算半篇效果), so reuse is discounted.
 *
 * A preference — the domains a person sent the article's action to, the run's placement plan — puts an outlet first among the
 * admitted ones and never past an admission rule; `avoid` takes an outlet out. Neither is a gate on the article.
 * @param {{ hard: any[], article: any, engines: string[], outcomes: Map<string, any[]>, sources: Map<string, any>, usage: Map<string, number>,
 *   blocked: Set<string>, excluded?: Set<string>, preferred?: Set<string>, userPreferred?: Set<string>, avoid?: Set<string> }} input
 * @returns {Array<{ media: any, score: number, preferred: boolean }>}
 */
export function rankOutlets({ hard, article, engines, outcomes, sources, usage, blocked, excluded = new Set(), preferred = new Set(), userPreferred = new Set(), avoid = new Set() }) {
  return hard
    .filter((media) => !excluded.has(mediaKey(media.mediaType, media.resourceId)))
    .filter((media) => !outletNamed(avoid, media))
    .filter((media) => outletProblems(media, {
      source: sourceFor(sources, media),
      domainCount: usage.get(media.domain) ?? 0,
      outletBlocked: blocked.has(mediaKey(media.mediaType, media.resourceId)),
    }).length === 0)
    .map((media) => ({ media, preferred: outletNamed(preferred, media) || outletUserDomainNamed(userPreferred, media), score: scoreOutlet(media, {
      article, engines, outcomes: outcomes.get(mediaKey(media.mediaType, media.resourceId)) ?? [], source: sourceFor(sources, media),
    }) / (1 + (usage.get(media.domain) ?? 0)) }))
    .sort((a, b) => Number(b.preferred) - Number(a.preferred) || b.score - a.score || (a.media.priceCny ?? 0) - (b.media.priceCny ?? 0));
}

/**
 * What the run's placement plan (`geo_write placement_plan`) says about one article: the outlets it prefers for it (an entry with no
 * scope is the project's; with `articleIds`, `groupIds` or `layer` only the articles it names) and the outlets to avoid.
 * @param {{ data?: Record<string, any> } | null | undefined} plan @param {any} article
 */
export function placementPlanFor(plan, article) {
  const data = plan?.data && typeof plan.data === "object" ? plan.data : {};
  const list = (/** @type {unknown} */ value) => (Array.isArray(value) ? value.filter((entry) => typeof entry === "string" && entry.trim()).map(bareName) : []);
  const preferred = new Set();
  for (const entry of Array.isArray(data.preferred) ? data.preferred : []) {
    if (!entry || typeof entry !== "object") continue;
    const articleIds = list(entry.articleIds).length ? new Set(entry.articleIds.map(String)) : null;
    const groupIds = list(entry.groupIds).length ? new Set(entry.groupIds.map(String)) : null;
    if (articleIds && !articleIds.has(String(article?.id ?? ""))) continue;
    if (groupIds && !groupIds.has(String(article?.groupId ?? ""))) continue;
    if (entry.layer && article?.layer && entry.layer !== article.layer) continue;
    for (const name of list(entry.outlets)) preferred.add(name);
  }
  return { preferred, avoid: new Set(list(data.avoid)) };
}

/** The project's registered drug names: the spans a published page must keep. @param {any} project */
export function drugTerms(project) {
  const product = project?.product ?? {};
  const terms = [product.brandName, product.genericName, ...(Array.isArray(product.aliases) ? product.aliases : [])];
  for (const competitor of Array.isArray(project?.competitors) ? project.competitors : []) terms.push(competitor?.brandName, competitor?.genericName);
  return [...new Set(terms.filter((term) => typeof term === "string" && term.trim().length >= 2).map((term) => term.trim()))];
}

// ------------------------------------------------------------ money view
// `projectMoney` (the ledger → money view) lives in geoMarketStore.mjs, where
// the reserve's in-transaction budget check and the GEO service read it too.

/**
 * Where a project's ledger and its orders disagree: every order's outstanding
 * reserve must equal what its state holds, its settlement must equal the
 * ledger's, and no refund may exceed what was settled.
 * @param {any[]} orders @param {Array<{ orderId: string | null, kind: string, amountCny: number }>} sums
 */
export function projectIdentityBreaks(orders, sums) {
  /** @type {Map<string, { reserve: number, release: number, settle: number, refund: number }>} */
  const byOrder = new Map();
  for (const row of sums) {
    if (!row.orderId || row.kind === "budget_set") continue;
    const entry = byOrder.get(row.orderId) ?? { reserve: 0, release: 0, settle: 0, refund: 0 };
    if (row.kind in entry) entry[/** @type {"reserve"} */ (row.kind)] += row.amountCny;
    byOrder.set(row.orderId, entry);
  }
  const breaks = [];
  const known = new Set();
  const eps = MARKET_RULES.epsilonCny;
  for (const order of orders) {
    known.add(order.id);
    const money = byOrder.get(order.id) ?? { reserve: 0, release: 0, settle: 0, refund: 0 };
    // Settled only up to the reserve: a write-off above it holds nothing (projectMoney).
    const outstanding = round2(money.reserve - money.release - Math.min(money.settle, money.reserve));
    const expected = round2(heldReserve(order));
    if (Math.abs(outstanding - expected) > eps) breaks.push({ orderId: order.id, problem: "reserve_mismatch", ledger: outstanding, expected });
    const settled = order.settledCny ?? 0;
    if (Math.abs(round2(money.settle) - round2(settled)) > eps) breaks.push({ orderId: order.id, problem: "settle_mismatch", ledger: round2(money.settle), expected: settled });
    if (money.refund - money.settle > eps) breaks.push({ orderId: order.id, problem: "refund_above_settle" });
  }
  for (const orderId of byOrder.keys()) {
    if (!known.has(orderId)) breaks.push({ orderId, problem: "ledger_without_order" });
  }
  return breaks;
}

// ----------------------------------------------------- vendor balance model

/** @param {any} row a reconciliation row */
function anchorOf(row) {
  return {
    day: row.day,
    balance: Number(row.details?.anchorBalance ?? row.balance),
    at: String(row.details?.observedAt ?? row.createdAt),
  };
}

/** The balance the vendor should hold now, from an anchor and the flows since. @param {ReturnType<typeof context>} ctx @param {{ balance: number, at: string }} anchor */
async function expectedBalance(ctx, anchor) {
  const flows = await ctx.store.platformFlowsSince(anchor.at);
  const sum = (/** @type {Array<{ amountCny: number }>} */ rows) => rows.reduce((total, row) => total + row.amountCny, 0);
  return {
    expected: round2(anchor.balance - sum(flows.charges) + sum(flows.refunds) + sum(flows.topups) + sum(flows.adjustments)),
    flows: {
      charges: { count: flows.charges.length, amountCny: round2(sum(flows.charges)) },
      refunds: { count: flows.refunds.length, amountCny: round2(sum(flows.refunds)) },
      topups: { count: flows.topups.length, amountCny: round2(sum(flows.topups)) },
      adjustments: { count: flows.adjustments.length, amountCny: round2(sum(flows.adjustments)) },
    },
  };
}

/**
 * The anchor every balance expectation starts from; the first one is taken
 * before the first order is ever sent, so every charge is counted after it.
 * @param {ReturnType<typeof context>} ctx
 */
async function ensureAnchor(ctx) {
  const latest = await ctx.store.latestReconciliation();
  if (latest) return anchorOf(latest);
  const { money, powerCount } = await ctx.market.balance();
  const now = ctx.now();
  // Nothing has moved money before the opening, so it may sit a millisecond
  // early: a charge written in the same millisecond still falls after it.
  const observedAt = new Date(now.getTime() - 1).toISOString();
  const row = await ctx.store.upsertReconciliation({
    day: zonedDay(now, ctx.timeZone), ours: money, vendor: money, balance: money, diff: 0, status: "ok",
    details: { kind: "opening", observedAt, anchorBalance: money, powerCount }, at: now.toISOString(),
  });
  return anchorOf(row);
}

/** Whether new orders are stopped: the latest reconciliation broke and no operator cleared it. @param {ReturnType<typeof context>} ctx */
async function stopState(ctx) {
  const latest = await ctx.store.latestReconciliation();
  if (latest?.status === "mismatch" && !latest.details?.clearedAt) return { stopped: true, day: latest.day };
  return { stopped: false, day: latest?.day ?? null };
}

// ---------------------------------------------------------------- catalogue

const categoryCache = new WeakMap();

/** @param {ReturnType<typeof context>} ctx @param {"website" | "wemedia"} mediaType */
async function loadCategories(ctx, mediaType) {
  const cached = categoryCache.get(ctx.market)?.[mediaType];
  if (cached && ctx.now().getTime() - cached.at < MARKET_RULES.categoryCacheMs) return cached.map;
  /** @type {Map<string, Map<string, string>>} */
  const map = new Map();
  for (const field of MEDIA_FIELD_TYPES) {
    try {
      const rows = await ctx.market.fields(mediaType, field);
      map.set(field, new Map(rows.map((row) => [row.id, row.title])));
    } catch {
      // A field the vendor does not name leaves its ids unnamed; the sync goes on.
    }
  }
  const entry = categoryCache.get(ctx.market) ?? {};
  entry[mediaType] = { at: ctx.now().getTime(), map };
  categoryCache.set(ctx.market, entry);
  return map;
}

/**
 * Read an outlet's case page: verified when it resolves and the page stays on
 * the domain its case link names.
 * @param {ReturnType<typeof context>} ctx @param {any} media
 */
async function checkDomain(ctx, media, signal = undefined) {
  const checkedAt = ctx.now().toISOString();
  if (!media.caseLink || !media.domain) return { domainVerified: false, flags: { domainCheckedAt: checkedAt, domainCheck: "no_case_link" } };
  try {
    const timeout = AbortSignal.timeout(MARKET_RULES.pageReadTimeoutMs);
    const read = await /** @type {any} */ (ctx.webReader).read(media.caseLink, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    const finalHost = hostOf(read?.receipt?.finalUrl ?? media.caseLink);
    const matches = registrableDomain(finalHost) === media.domain;
    return { domainVerified: matches, flags: { domainCheckedAt: checkedAt, domainCheck: matches ? "ok" : "left_domain", domainFinalHost: finalHost } };
  } catch {
    return { domainVerified: false, flags: {}, indeterminate: true };
  }
}

/** Explicitly recheck a bounded set of catalogue case links, never a caller-supplied URL. */
export async function recheckSelectedDomain(deps, domain, beforeRead = async () => {}, signal = undefined) {
  const ctx = context(deps);
  domain = dnsKey(domain);
  if (!ctx.configured || !ctx.webReader) throw new HttpError(503, "geo_source_preview_interrupted", "Source verification is unavailable.");
  const rows = await ctx.store.listPreferredMedia({ names: [domain], maxPriceCny: MARKET_RULES.autoSelectMaxPriceCny,
    includeUnavailable: true, includeUnverifiedHost: true });
  const nowMs = ctx.now().getTime();
  const matching = rows.filter((media) => {
    const host = dnsKey(hostOf(media.caseLink));
    return host && registrableDomain(host) === media.domain && (media.domain === domain || host === domain);
  });
  const selected = matching.filter((media) => !supplementalDomainFresh(media, nowMs) || !currentDomainProof(media));
  const lastAttempt = (/** @type {any} */ media) => Date.parse(media.flags?.manualDomainCheckAt ?? "") || 0;
  const ready = selected.filter((media) => lastAttempt(media) <= nowMs - 60_000)
    .sort((a, b) => lastAttempt(a) - lastAttempt(b) || String(a.resourceId).localeCompare(String(b.resourceId)));
  let checked = 0, verified = 0, coolingDown = selected.length - ready.length;
  for (const media of ready.slice(0, 3)) {
    await beforeRead();
    if (signal?.aborted) throw new HttpError(503, "geo_source_preview_interrupted", "Source verification was interrupted.");
    const now = ctx.now();
    const token = randomBytes(16).toString("hex");
    let claimed;
    try { claimed = await ctx.store.claimDomainRecheck(media, token, now.toISOString(), new Date(now.getTime() - 60_000).toISOString()); }
    catch (cause) { const error = new HttpError(503, "geo_source_preview_interrupted", "Source verification was interrupted."); error.cause = cause; throw error; }
    if (!claimed) {
      coolingDown += 1;
      continue;
    }
    await beforeRead();
    if (signal?.aborted) throw new HttpError(503, "geo_source_preview_interrupted", "Source verification was interrupted.");
    const verdict = await checkDomain(ctx, media, signal);
    if (signal?.aborted) throw new HttpError(503, "geo_source_preview_interrupted", "Source verification was interrupted.");
    await beforeRead();
    if (signal?.aborted) throw new HttpError(503, "geo_source_preview_interrupted", "Source verification was interrupted.");
    if (verdict.indeterminate) { checked += 1; continue; }
    let finished;
    try { finished = await ctx.store.finishDomainRecheck(media, token, verdict); }
    catch (cause) { const error = new HttpError(503, "geo_source_preview_interrupted", "Source verification was interrupted."); error.cause = cause; throw error; }
    if (finished) {
      checked += 1;
      if (verdict.domainVerified) verified += 1;
    }
  }
  return { checked, verified, coolingDown, remaining: Math.max(0, ready.length - 3) + coolingDown, alreadyVerified: matching.length - selected.length };
}

/**
 * Sync both catalogues, then verify the domains of outlets that could be
 * placed (a bounded number per sync, medical categories first).
 * @param {MarketDeps} deps
 */
export async function tickCatalogue(deps) {
  const ctx = context(deps);
  if (!ctx.configured) return { skipped: "market_unconfigured" };
  const counts = { rows: 0, pages: 0, invalid: 0, blacklisted: 0, priceChanges: 0, unavailable: 0, complete: /** @type {Record<string, boolean>} */ ({}),
    domainChecks: 0, domainsVerified: 0, errors: /** @type {string[]} */ ([]) };
  const remarkJudgments = new Map();
  let catalogueOwner;
  for (const mediaType of MEDIA_TYPES) {
    const categories = await loadCategories(ctx, /** @type {"website" | "wemedia"} */ (mediaType));
    const started = ctx.now().toISOString();
    let complete = false;
    try {
      for (let page = 1; page <= MARKET_RULES.catalogMaxPages; page += 1) {
        const before = ctx.market.counters?.invalidRows ?? 0;
        const { rows, received } = await ctx.market.mediaList(mediaType, { page, pageSize: MARKET_RULES.catalogPageSize });
        counts.pages += 1;
        counts.invalid += (ctx.market.counters?.invalidRows ?? 0) - before;
        if (!received) { complete = true; break; }
        const existing = new Map((await ctx.store.getMediaRows(mediaType, rows.map((row) => row.resourceId))).map((row) => [row.resourceId, row]));
        const syncedAt = ctx.now().toISOString();
        const mapped = rows.map((row) => catalogueRow(row, /** @type {"website" | "wemedia"} */ (mediaType), categories, existing.get(row.resourceId), syncedAt));
        // Cache identical remarks for this sync; repeated catalogue text is judged once.
        for (const row of mapped) {
          if (row.remarks && deps.judgeService) {
            try {
              let result = remarkJudgments.get(row.remarks);
              if (!result) {
                // Shared catalogue work belongs to the platform's actual internal project.
                // Resolve it lazily; a missing billing owner keeps the lexical verdict.
                catalogueOwner ??= Promise.resolve().then(() => deps.catalogueJudgeContext?.()).catch(() => null);
                const owner = await catalogueOwner;
                result = owner?.userId && owner.projectId
                  ? await deps.judgeService.judge("J22", { remark: row.remarks }, { ...owner, module: "geo" })
                  : { outcome: "fallback" };
                remarkJudgments.set(row.remarks, result);
              }
              if (['settled', 'escalated'].includes(result?.outcome) && typeof result.value?.blacklisted === "boolean") {
                const value = result.value;
                row.blacklisted ||= value.blacklisted || value.medicalExcluded || value.contactRequired;
                if (row.blacklisted && !row.blacklistReason) row.blacklistReason = "semantic_remark";
                row.flags = { ...row.flags, remarkJudgment: value, urgent: value.urgent === true, linkRetention: value.linkRetention === true,
                  weekend: typeof value.weekendPosting === "boolean" ? value.weekendPosting : row.flags.weekend,
                  silentEdits: row.flags.silentEdits || value.changesCopy === true,
                  indexingPromise: row.flags.indexingPromise || value.promisesIndex === true,
                  medicalRefused: row.flags.medicalRefused || value.medicalExcluded === true,
                  contactAllowed: row.flags.contactAllowed || value.contactRequired === true };
              }
            } catch { /* Regex blacklist and score flags remain the fallback. */ }
          }
          if (row.blacklisted) counts.blacklisted += 1;
          const stored = existing.get(row.resourceId);
          if (stored && stored.priceCny !== row.priceCny) counts.priceChanges += 1;
        }
        await ctx.store.upsertMediaRows(mapped);
        counts.rows += mapped.length;
        if (received < MARKET_RULES.catalogPageSize) { complete = true; break; }
      }
    } catch (error) {
      counts.errors.push(`${mediaType}:${/** @type {any} */ (error)?.code ?? "failed"}`);
    }
    counts.complete[mediaType] = complete;
    // Only a sync that saw every page may say what is gone.
    if (complete) counts.unavailable += await ctx.store.markUnseenMediaUnavailable(mediaType, started);
  }
  if (ctx.webReader) {
    const recheckBefore = ctx.now().getTime() - MARKET_RULES.domainRecheckDays * DAY;
    const due = await ctx.store.listDueDomainChecks({ maxPriceCny: MARKET_RULES.autoSelectMaxPriceCny,
      checkedBefore: new Date(recheckBefore).toISOString(), attemptedBefore: new Date(ctx.now().getTime() - 60_000).toISOString(),
      limit: MARKET_RULES.domainChecksPerSync });
    for (const media of due) {
      if (!media.caseLink || !media.domain) continue;
      const now = ctx.now();
      const token = randomBytes(16).toString("hex");
      if (!await ctx.store.claimDomainRecheck(media, token, now.toISOString(), new Date(now.getTime() - 60_000).toISOString())) continue;
      const verdict = await checkDomain(ctx, media);
      if (verdict.indeterminate) { counts.domainChecks += 1; continue; }
      if (!await ctx.store.finishDomainRecheck(media, token, verdict)) continue;
      counts.domainChecks += 1;
      if (verdict.domainVerified) counts.domainsVerified += 1;
    }
  }
  return counts;
}

// ------------------------------------------------------------------ orders

/** @param {ReturnType<typeof context>} ctx */
async function blockedOutlets(ctx) {
  const unknown = await ctx.store.listDecisionOrders({ states: ["unknown"] });
  return new Set(unknown.map((order) => mediaKey(order.mediaType, order.resourceId)));
}

/** @param {ReturnType<typeof context>} ctx @param {string[]} domains @param {string} geoProjectId */
async function sourcesByDomain(ctx, geoProjectId, domains) {
  /** @type {Map<string, any>} */
  const map = new Map();
  const unique = [...new Set(domains.filter(Boolean).map(dnsKey))];
  for (let index = 0; index < unique.length; index += 1_000) {
    for (const source of await ctx.store.getSources(geoProjectId, unique.slice(index, index + 1_000))) {
      const key = dnsKey(source.domain);
      if (unique.includes(key)) map.set(key, map.has(key) ? mergeSources(map.get(key), source) : source);
    }
  }
  return map;
}

/** @param {any} media */
function mediaSourceDomains(media) {
  const host = media.flags?.domainFinalHost;
  const verifiedHost = media.domainVerified === true && media.flags?.domainCheck === 'ok'
    && registrableDomain(dnsKey(host)) === dnsKey(media.domain) ? host : null;
  return [media.domain, media.flags?.host, verifiedHost].filter(Boolean);
}

/** @param {Map<string, any>} sources @param {any} media */
function sourceFor(sources, media) {
  const keys = new Set(mediaSourceDomains(media).map(dnsKey));
  const matches = [...keys].map((key) => sources.get(key)).filter(Boolean);
  if (!matches.length) return null;
  return matches.slice(1).reduce(mergeSources, matches[0]);
}

/** @param {any} canonical @param {any} host */
function mergeSources(canonical, host) {
  const strict = (/** @type {unknown} */ a, /** @type {unknown} */ b) =>
    a === false || b === false ? false : a === true && b === true ? true : null;
  return { ...canonical, impostor: Boolean(canonical.impostor || host.impostor),
    blacklistReason: canonical.blacklistReason || host.blacklistReason || null,
    icpMatches: strict(canonical.icpMatches, host.icpMatches), newsIndexed: strict(canonical.newsIndexed, host.newsIndexed),
    medicalVertical: strict(canonical.medicalVertical, host.medicalVertical) };
}

/**
 * The project's orders counted against the same-domain cap: planned or placed
 * in the last 30 days, per outlet domain.
 * @param {ReturnType<typeof context>} ctx @param {string} geoProjectId @param {Map<string, any>} mediaByKey
 */
async function domainUsage(ctx, geoProjectId, mediaByKey) {
  const since = new Date(ctx.now().getTime() - MARKET_RULES.sameDomainWindowDays * DAY).toISOString();
  const orders = await ctx.store.listDecisionOrders({ geoProjectId, states: [...DOMAIN_CAP_STATES], createdSince: since });
  const missing = orders.filter((order) => !mediaByKey.has(mediaKey(order.mediaType, order.resourceId)));
  for (const mediaType of MEDIA_TYPES) {
    const ids = missing.filter((order) => order.mediaType === mediaType).map((order) => order.resourceId);
    for (let index = 0; index < ids.length; index += 1_000) {
      for (const media of await ctx.store.getMediaRows(mediaType, ids.slice(index, index + 1_000))) mediaByKey.set(mediaKey(media.mediaType, media.resourceId), media);
    }
  }
  /** @type {Map<string, number>} */
  const usage = new Map();
  for (const order of orders) {
    const domain = mediaByKey.get(mediaKey(order.mediaType, order.resourceId))?.domain;
    if (domain) usage.set(domain, (usage.get(domain) ?? 0) + 1);
  }
  return { usage, orders };
}

/** What today's reserves still commit for a project, net of same-day releases (dailyReserved). @param {ReturnType<typeof context>} ctx @param {string} geoProjectId */
async function reservedToday(ctx, geoProjectId) {
  const since = zonedDayStart(ctx.now(), ctx.timeZone).toISOString();
  return dailyReserved(await ctx.store.ledgerSums({ geoProjectId, since }));
}

/**
 * What a ranking reads about a project, once: the outlets that may be placed from, what our own placements taught about each, the
 * project's source table for them, and how often a domain was used lately.
 * @param {ReturnType<typeof context>} ctx @param {any} project @param {any[]} candidates
 */
async function rankingFacts(ctx, project, candidates) {
  const mediaByKey = new Map(candidates.map((media) => [mediaKey(media.mediaType, media.resourceId), media]));
  const { usage, orders: recent } = await domainUsage(ctx, project.id, mediaByKey);
  const hard = placeableOutlets(candidates);
  const sources = await sourcesByDomain(ctx, project.id, hard.flatMap(mediaSourceDomains));
  /** @type {Map<string, any[]>} */
  const outcomes = new Map();
  for (let index = 0; index < hard.length; index += 1_000) {
    for (const row of await ctx.store.getMediaOutcomes(hard.slice(index, index + 1_000).map((media) => ({ mediaType: media.mediaType, resourceId: media.resourceId })))) {
      const key = mediaKey(row.mediaType, row.resourceId);
      outcomes.set(key, [...(outcomes.get(key) ?? []), row]);
    }
  }
  return { usage, recent, hard, sources, outcomes };
}

/**
 * What a person's choices do to this tick's plan, as the derived actions say it (`placementChoices` of the deps; none = nothing is
 * chosen). A failed read is the caller's to stop on: spending waits for it.
 * @param {ReturnType<typeof context>} ctx @param {any} project
 * @returns {Promise<{ skippedArticleIds: Set<string>, preferredByArticle: Map<string, string[]> }>}
 */
async function placementChoicesOf(ctx, project) {
  const none = { skippedArticleIds: new Set(), preferredByArticle: new Map() };
  if (!ctx.placementChoices) return none;
  const read = await ctx.placementChoices(project);
  return { skippedArticleIds: read?.skippedArticleIds ?? none.skippedArticleIds, preferredByArticle: read?.preferredByArticle ?? none.preferredByArticle };
}

/**
 * Plan placements for one project's publishable articles: one outlet per
 * article that has no live order, the best-scoring admitted outlet whose
 * reserve fits what the budget has left. An article a person set aside is not
 * planned; the outlet they sent its action to ranks first among the admitted.
 * @param {ReturnType<typeof context>} ctx @param {any} project @param {any[]} candidates
 * @param {Set<string>} blocked @param {Record<string, any>} counts
 * @param {{ skippedArticleIds: Set<string>, preferredByArticle: Map<string, string[]> }} choices
 * @param {Map<string, any>} candidatesByKey
 */
async function planProject(ctx, project, candidates, blocked, counts, choices, candidatesByKey) {
  // The articles that can take a placement: not the ones that already hold an order (placed, being placed or planned), which are
  // the oldest and, in a project that has placed a good many, all of the first two hundred (M-4).
  const articles = await ctx.store.listPlaceableArticles(project.id, 200, { withoutOrderIn: LIVE_STATES });
  if (!articles.length) return;
  const articleOrders = await ctx.store.listDecisionOrders({ geoProjectId: project.id, articleIds: articles.map((article) => article.id) });
  const preferredNames=new Set();
  for(const article of articles) {
    if(choices.skippedArticleIds.has(String(article.id)) || articleProblems(article).length)continue;
    const mine=articleOrders.filter(order=>order.articleId===article.id && !neverAttempted(order));
    if(mine.filter(order=>LIVE_STATES.includes(order.state)).length>=MARKET_RULES.placementsPerArticle
      || mine.filter(order=>!LIVE_STATES.includes(order.state)).length>=MARKET_RULES.maxFailedPlacementsPerArticle)continue;
    for(const name of choices.preferredByArticle.get(String(article.id)) ?? []) preferredNames.add(bareName(name));
  }
  const baseKeys=new Set(candidates.map(media=>mediaKey(media.mediaType,media.resourceId)));
  const extra=preferredNames.size ? await ctx.store.listPreferredMedia({names:[...preferredNames],maxPriceCny:MARKET_RULES.autoSelectMaxPriceCny}) : [];
  const checkedAt=ctx.now().getTime();
  const extraByKey=new Map(extra.filter(media=>!baseKeys.has(mediaKey(media.mediaType,media.resourceId)) && supplementalDomainFresh(media,checkedAt))
    .map(media=>[mediaKey(media.mediaType,media.resourceId),media]));
  const expanded=[...candidates,...extraByKey.values()];
  const { usage, recent, hard, sources, outcomes } = await rankingFacts(ctx, project, expanded);
  const money = projectMoney(project, await ctx.store.ledgerSums({ geoProjectId: project.id }));
  // What the plans already made hold back from the budget is every planned order of the project, not those of the articles listed above.
  const plannedReserve = (await ctx.store.listDecisionOrders({ geoProjectId: project.id, states: ["planned"] }))
    .reduce((total, order) => total + (order.reserveCny ?? 0), 0);
  let room = round2((money.availableCny ?? 0) - plannedReserve);
  const plan = ctx.store.latestPlacementPlan ? await ctx.store.latestPlacementPlan(project.id) : null;
  const plans = [];
  const ordered = [...articles].sort((a, b) => Number(b.layer === "correction") - Number(a.layer === "correction"));
  for (const article of ordered) {
    const mine = articleOrders.filter((order) => order.articleId === article.id && !neverAttempted(order));
    const live = mine.filter((order) => LIVE_STATES.includes(order.state));
    const failed = mine.filter((order) => !LIVE_STATES.includes(order.state));
    if (live.length >= MARKET_RULES.placementsPerArticle) continue;
    if (failed.length >= MARKET_RULES.maxFailedPlacementsPerArticle) { counts.skipped.article_attempts_exhausted = (counts.skipped.article_attempts_exhausted ?? 0) + 1; continue; }
    const problems = articleProblems(article);
    if (problems.length) { for (const problem of problems) counts.skipped[problem] = (counts.skipped[problem] ?? 0) + 1; continue; }
    if (choices.skippedArticleIds.has(String(article.id))) { counts.skipped.action_skipped = (counts.skipped.action_skipped ?? 0) + 1; continue; }
    const excluded = new Set(mine.map((order) => mediaKey(order.mediaType, order.resourceId)));
    const wanted = placementPlanFor(plan, article);
    const userPreferred=new Set((choices.preferredByArticle.get(String(article.id)) ?? []).map(bareName));
    const eligible=hard.filter(media=>baseKeys.has(mediaKey(media.mediaType,media.resourceId)) || outletUserDomainNamed(userPreferred,media));
    const ranked = rankOutlets({ hard:eligible, article, engines: project.engines ?? [], outcomes, sources, usage, blocked, excluded,
      preferred: wanted.preferred, userPreferred, avoid: wanted.avoid });
    const pick = ranked.find(({ media }) => reserveFor(media.priceCny) <= room + MARKET_RULES.epsilonCny);
    if (!pick) { counts.skipped[ranked.length ? "budget_exhausted" : "no_admitted_outlet"] = (counts.skipped[ranked.length ? "budget_exhausted" : "no_admitted_outlet"] ?? 0) + 1; continue; }
    const reserve = reserveFor(pick.media.priceCny);
    room = round2(room - reserve);
    usage.set(pick.media.domain, (usage.get(pick.media.domain) ?? 0) + 1);
    plans.push({
      userId: project.userId, geoProjectId: project.id, articleId: article.id, mediaType: pick.media.mediaType, resourceId: pick.media.resourceId,
      priceCny: pick.media.priceCny, reserveCny: reserve,
      domainFreshRequired: extraByKey.has(mediaKey(pick.media.mediaType, pick.media.resourceId)),
      detail: { score: pick.score, domain: pick.media.domain, layer: article.layer, recentOrders: recent.length, ...(pick.preferred ? { preferred: true } : {}) },
    });
  }
  // One at a time: the store holds an article to one live order, and a plan a
  // concurrent writer beat to its article is skipped without losing the rest.
  for (const made of plans) {
    try {
      const inserted=await ctx.store.insertOrders([made], ctx.now().toISOString());
      counts.planned += inserted.length;
      const key=mediaKey(made.mediaType,made.resourceId),supplement=extraByKey.get(key);
      if(inserted.length && supplement)candidatesByKey.set(key,supplement);
    } catch (error) {
      if (/** @type {any} */ (error)?.code !== "geo_order_article_live") throw error;
      counts.skipped.article_already_live = (counts.skipped.article_already_live ?? 0) + 1;
    }
  }
}

/** How long the catalogue a page's preview ranks over is reused. */
const PREVIEW_CATALOGUE_MS = 60_000;
/** The most market outlets one group's preview adds in front of what the engines cite. */
const PREVIEW_OUTLETS = 3;
/** @type {WeakMap<object, { at: number, rows: any[] }>} */
const previewCatalogues = new WeakMap();

/**
 * The platform's read-only recommendation of where each group's article would go: {@link rankOutlets} over the same catalogue, the
 * same outcomes and the same project sources as {@link planProject} — and nothing is ordered by asking. The candidates a group
 * already has (what its answers cite, the strategy's layout, the brand's own channels) come back with what the market says of them
 * (price, whether it would place there and why not), and the market's best outlets come first.
 *
 * Without a configured market there is no ranking to show and the candidates come back as they were.
 *
 * @param {MarketDeps} deps
 * @param {{ project: any, groups: Array<{ id: string, aliasIds?: string[], isControl?: boolean }>, candidates: Map<string, Array<Record<string, any>>>,
 *   choices?: Array<{ key: string, skipped?: boolean, sourceDomain?: string | null }>, articles?: any[], actions?: any[] }} input
 * @returns {Promise<Map<string, Array<Record<string, any>>>>}
 */
export async function previewOutlets(deps, { project, groups, candidates, choices = [], articles = [], actions = null }) {
  const ctx = context(deps);
  /** @type {Map<string, Array<Record<string, any>>>} */
  const out = new Map(candidates);
  if (!ctx.configured) return out;
  const cached = previewCatalogues.get(ctx.store);
  const nowMs = ctx.now().getTime();
  let catalogue = cached && nowMs - cached.at < PREVIEW_CATALOGUE_MS ? cached.rows : null;
  if (!catalogue) {
    catalogue = await ctx.store.listCandidateMedia({ maxPriceCny: MARKET_RULES.autoSelectMaxPriceCny, limit: 5_000 });
    previewCatalogues.set(ctx.store, { at: nowMs, rows: catalogue });
  }
  const baseKeys=new Set(catalogue.map(media=>mediaKey(media.mediaType,media.resourceId)));
  // A selected source is attached to the action that selected it, not to every action in its group.
  /** @type {Array<{ groupId: string | null, actionKey: string, domain: string, articleIds: string[] }>} */
  const swapped = [];
  if (actions) {
    for(const action of actions) if(action?.key && action.choice?.sourceDomain && action.status!=='skipped') {
      swapped.push({groupId:action.group?.id ? String(action.group.id) : null,actionKey:String(action.key),domain:bareName(action.choice.sourceDomain),articleIds:Array.isArray(action.articleIds)?action.articleIds.map(String):[]});
    }
  } else {
    for (const choice of choices) {
      const parsed = choice.sourceDomain && choice.skipped !== true ? parseGeoActionKey(choice.key) : null;
      if (parsed?.groupId && parsed.kind!=='correct_error') swapped.push({ groupId: parsed.groupId, actionKey:choice.key, domain:bareName(choice.sourceDomain), articleIds:[] });
    }
  }
  const names=[...new Set(swapped.map(entry=>entry.domain))];
  const found=names.length ? await ctx.store.listPreferredMedia({names,maxPriceCny:MARKET_RULES.autoSelectMaxPriceCny,includeUnavailable:true,includeUnverifiedHost:true}) : [];
  const fresh=found.filter(media=>!baseKeys.has(mediaKey(media.mediaType,media.resourceId)) && supplementalDomainFresh(media,nowMs));
  const expanded=[...catalogue,...fresh];
  const blocked = await blockedOutlets(ctx);
  const facts = await rankingFacts(ctx, project, expanded);
  for (const [domain,source] of await sourcesByDomain(ctx,project.id,found.flatMap(mediaSourceDomains))) {
    if(!facts.sources.has(domain))facts.sources.set(domain,source);
  }
  const plan = ctx.store.latestPlacementPlan ? await ctx.store.latestPlacementPlan(project.id) : null;
  const pending=swapped.length ? await ctx.store.listDecisionOrders({geoProjectId:project.id,states:['planned']}) : [];
  const money=swapped.length ? projectMoney(project,await ctx.store.ledgerSums({geoProjectId:project.id})) : null;
  const room=money ? round2((money.availableCny ?? 0)-pending.reduce((total,order)=>total+(order.reserveCny ?? 0),0)) : 0;
  const selectedArticleIds=[...new Set(swapped.flatMap(entry=>entry.articleIds))];
  const history=selectedArticleIds.length ? await ctx.store.listDecisionOrders({geoProjectId:project.id,articleIds:selectedArticleIds}) : [];
  const historyByArticle=new Map();
  for(const order of history){const key=String(order.articleId),rows=historyByArticle.get(key) ?? [];rows.push(order);historyByArticle.set(key,rows);}
  const articleById=new Map(articles.map(item=>[String(item.id),item]));
  const matchesByName=new Map(),nameSet=new Set(names);
  for(const media of [...catalogue,...found]) for(const name of new Set([bareName(media.domain),bareName(media.flags?.host)])) {
    if(!nameSet.has(name))continue;
    const rows=matchesByName.get(name) ?? new Map();rows.set(mediaKey(media.mediaType,media.resourceId),media);matchesByName.set(name,rows);
  }
  const genericHard=facts.hard.filter(media=>baseKeys.has(mediaKey(media.mediaType,media.resourceId)));
  const placeableIds=new Set(swapped.length ? (await ctx.store.listPlaceableArticles(project.id,200,{withoutOrderIn:LIVE_STATES})).map(item=>String(item.id)) : []);
  const byDomain = new Map();
  for (const media of catalogue) if (media.domain) byDomain.set(bareName(media.domain), media);

  /** @param {any} source */
  const conditionsOf = (source) => (source ? { icp: source.icpMatches, newsIndexed: source.newsIndexed, medical: source.medicalVertical } : {});
  /** A row for an outlet, as an action lists a source. @param {any} media @param {Array<string>} problems @param {Record<string, any> | null} existing */
  const rowOf = (media, problems, existing) => {
    const source = sourceFor(facts.sources, media);
    return {
      citedFor: {}, mentionsOurs: null, wrongOurs: null, cited: 0, ...(existing ?? {}),
      domain: bareName(media.domain), name: existing?.name ?? (media.name || null), kind: existing?.kind ?? "media", layer: existing?.layer ?? null,
      conditions: conditionsOf(source), price: media.priceCny, available: problems.length === 0, unavailableBecause: problems,
      route: "market", origin: existing?.origin ?? "market",
    };
  };

  /** @param {{groupId:string|null,actionKey:string,domain:string,articleIds:string[]}} choice @param {any[]} existing @param {any[]} mine */
  const scopedRow=(choice,existing,mine)=>{
    const wantedDomain=new Set([choice.domain]);
    const matching=[...(matchesByName.get(choice.domain)?.values() ?? [])];
    if(!matching.length) {
      const own=existing.find(candidate=>candidate.route==='own' && candidate.domain && bareName(candidate.domain)===choice.domain);
      return own ? {...own,actionKey:choice.actionKey} : {domain:choice.domain,actionKey:choice.actionKey,route:'not_in_market',
        available:false,unavailableBecause:['not_in_catalogue'],origin:'market'};
    }
    const valid=matching.filter(media=>outletUserDomainNamed(wantedDomain,media)
      && (baseKeys.has(mediaKey(media.mediaType,media.resourceId)) || supplementalDomainFresh(media,nowMs)));
    const relevant=actions ? choice.articleIds.map(id=>articleById.get(id)).filter(Boolean) : mine;
    const usable=relevant.filter(item=>{
      const orders=historyByArticle.get(String(item.id)) ?? [];
      return placeableIds.has(String(item.id)) && !articleProblems(item).length && !orders.some(order=>LIVE_STATES.includes(order.state))
        && orders.filter(order=>!LIVE_STATES.includes(order.state) && !neverAttempted(order)).length<MARKET_RULES.maxFailedPlacementsPerArticle;
    });
    const allowed=usable.flatMap(item=>{
      const excluded=new Set((historyByArticle.get(String(item.id)) ?? []).filter(order=>!neverAttempted(order)).map(order=>mediaKey(order.mediaType,order.resourceId)));
      return rankOutlets({hard:placeableOutlets(valid),article:item,engines:project.engines ?? [],outcomes:facts.outcomes,sources:facts.sources,usage:facts.usage,
        blocked,excluded,userPreferred:wantedDomain,avoid:placementPlanFor(plan,item).avoid}).filter(entry=>reserveFor(entry.media.priceCny)<=room+MARKET_RULES.epsilonCny);
    });
    const media=allowed[0]?.media ?? valid[0] ?? matching[0];
    const strict=outletUserDomainNamed(wantedDomain,media),isBase=baseKeys.has(mediaKey(media.mediaType,media.resourceId));
    const reasons=outletProblems(media,{source:sourceFor(facts.sources,media),domainCount:facts.usage.get(media.domain) ?? 0,outletBlocked:blocked.has(mediaKey(media.mediaType,media.resourceId))});
    if(!strict)reasons.push('domain_unverified');
    else if(!isBase && !supplementalDomainFresh(media,nowMs))reasons.push('domain_check_stale');
    if(relevant.some(item=>outletNamed(placementPlanFor(plan,item).avoid,media)))reasons.push('avoided_by_plan');
    if(!usable.length)reasons.push('article_not_ready');
    else if(!allowed.length && !reasons.length)reasons.push('placement_not_ready');
    const known=existing.find(candidate=>candidate.domain && (bareName(candidate.domain)===choice.domain
      || strict && bareName(candidate.domain)===bareName(media.domain))) ?? null;
    const row=rowOf(media,allowed.length?[]:reasons,known);
    return {...row,domain:choice.domain,actionKey:choice.actionKey,available:allowed.length>0,
      ...(strict && bareName(media.domain)!==choice.domain ? {canonicalDomain:bareName(media.domain)} : {})};
  };

  for (const group of groups) {
    if (group.isControl) continue;
    const ids = new Set([group.id, ...(group.aliasIds ?? [])]);
    const mine = articles.filter((article) => article.groupId && ids.has(String(article.groupId)) && article.layer !== "correction" && article.status !== "withdrawn");
    const latest = [...mine].sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")))[0] ?? null;
    const article = { id: latest?.id ?? null, groupId: group.id, layer: latest?.layer ?? null };
    const wanted = placementPlanFor(plan, article);
    const selected=swapped.filter(entry=>entry.groupId && ids.has(entry.groupId));
    const ranked = rankOutlets({ hard: genericHard, article, engines: project.engines ?? [], outcomes: facts.outcomes, sources: facts.sources, usage: facts.usage,
      blocked, preferred: wanted.preferred, avoid: wanted.avoid });
    const existing = candidates.get(group.id) ?? [];
    /** @type {Map<string, Record<string, any>>} */
    const listed = new Map();
    /** @type {Array<Record<string, any>>} */
    const front = [];
    // The market's best outlets, in the plan's own order.
    for (const { media, score } of ranked) {
      if (front.length >= PREVIEW_OUTLETS) break;
      const known = existing.find((candidate) => candidate.domain && bareName(candidate.domain) === bareName(media.domain)) ?? null;
      const row = { ...rowOf(media, [], known), score };
      front.push(row);
      listed.set(row.domain, row);
    }
    // What was already listed: the market's word on it when it is an outlet of the catalogue.
    const rest = [];
    for (const candidate of existing) {
      const domain = candidate.domain ? bareName(candidate.domain) : null;
      if (domain && selected.some(entry=>entry.domain===domain)) {
        rest.push(candidate.route==='own' ? candidate : {...candidate,route:null,available:null,unavailableBecause:[]});
        continue;
      }
      if (domain && listed.has(domain)) continue;
      const media = domain ? byDomain.get(domain) : null;
      if (!media) {
        // An own channel is placed by its person; another outlet the catalogue does not list cannot be placed by the platform.
        rest.push(candidate.route === "own" ? candidate : { ...candidate, route: "not_in_market", unavailableBecause: [...(candidate.unavailableBecause ?? []), "not_in_catalogue"], available: false });
        continue;
      }
      const problems = outletProblems(media, {
        source: sourceFor(facts.sources, media), domainCount: facts.usage.get(media.domain) ?? 0, outletBlocked: blocked.has(mediaKey(media.mediaType, media.resourceId)),
      });
      const avoided = outletNamed(wanted.avoid, media) ? ["avoided_by_plan"] : [];
      const row = candidate.route === "own" ? candidate : rowOf(media, [...problems, ...avoided], candidate);
      listed.set(row.domain, row);
      rest.push(row);
    }
    // A swapped source the group's lists did not name still has to be shown with the market's word on it.
    for (const domain of wanted.preferred) {
      if (listed.has(domain) || rest.some((row) => row.domain && bareName(row.domain) === domain)) continue;
      const media = byDomain.get(domain);
      if (!media) continue;
      const problems = outletProblems(media, {
        source: sourceFor(facts.sources, media), domainCount: facts.usage.get(media.domain) ?? 0, outletBlocked: blocked.has(mediaKey(media.mediaType, media.resourceId)),
      });
      rest.push(rowOf(media, problems, null));
    }
    const scoped=selected.map(choice=>scopedRow(choice,existing,mine)).filter(Boolean);
    out.set(group.id, [...scoped,...front, ...rest]);
  }
  for(const choice of swapped.filter(entry=>entry.groupId===null)) {
    const scoped=scopedRow(choice,[],[]);
    if(scoped)out.set(`action:${choice.actionKey}`,[scoped]);
  }
  return out;
}

/**
 * Plans whose article stopped being placeable, or whose outlet stopped being
 * admissible, are withdrawn before anything is reserved for them.
 * @param {ReturnType<typeof context>} ctx @param {any} project @param {Map<string, any>} candidatesByKey @param {Record<string, any>} counts
 * @param {{ skippedArticleIds: Set<string> }} choices a plan for an article a person set aside is withdrawn: nothing is held for it
 */
async function withdrawStalePlans(ctx, project, candidatesByKey, counts, choices) {
  const planned = await ctx.store.listDecisionOrders({ geoProjectId: project.id, states: ["planned"] });
  if (!planned.length) return;
  // The ranking catalogue is a bounded sample. An existing plan outside that
  // sample must be checked by its actual media key before it is withdrawn.
  for (const mediaType of MEDIA_TYPES) {
    const ids = [...new Set(planned.filter(order => order.mediaType === mediaType && !candidatesByKey.has(mediaKey(order.mediaType, order.resourceId)))
      .map(order => String(order.resourceId)))];
    for (let offset = 0; offset < ids.length; offset += 1000) {
      for (const media of await ctx.store.getMediaRows(mediaType, ids.slice(offset, offset + 1000))) {
        if (media.available && !media.blacklisted && media.priceCny != null && media.priceCny <= MARKET_RULES.autoSelectMaxPriceCny) {
          candidatesByKey.set(mediaKey(media.mediaType, media.resourceId), media);
        }
      }
    }
  }
  const articles = new Map();
  for (let offset = 0; offset < planned.length; offset += 500) {
    const page=planned.slice(offset, offset + 500);
    if (ctx.store.getOrderArticles) {
      const rows=await ctx.store.getOrderArticles(page);
      page.forEach((order,index)=>articles.set(order.id,rows[index] ?? null));
    } else {
      const rows=new Map((await ctx.store.getArticles(page.map(order=>order.articleId))).map(article=>[article.id,article]));
      for(const order of page) articles.set(order.id,rows.get(order.articleId) ?? null);
    }
  }
  for (const order of planned) {
    const media = candidatesByKey.get(mediaKey(order.mediaType, order.resourceId));
    const plannedArticle = articles.get(order.id);
    const articleIssues = articleProblems(plannedArticle);
    const reason = articleIssues[0] ?? (choices.skippedArticleIds.has(String(order.articleId)) ? "action_skipped" : null)
      ?? (!media ? "outlet_withdrawn" : media.priceCny !== order.priceCny ? "price_changed"
        : order.domainFreshRequired && !supplementalDomainFresh(media, ctx.now().getTime()) ? "domain_check_stale" : null);
    if (!reason) continue;
    if (await transition(ctx, order, "cancelled", { detail: { reason: `plan_withdrawn:${reason}` } })) counts.withdrawn += 1;
  }
}

/**
 * Reserved orders nobody is looking after any more:
 * - a send that started and never recorded its outcome is `unknown` — it may
 *   have reached the vendor — but only once the client's own send deadline
 *   has passed by a margin: until then another process may still be waiting
 *   for the vendor's answer, and declaring it unknown under that process
 *   would cost the order number it is about to receive;
 * - a reserve that never reached a send (reserve and send start are one write
 *   now; an older build could die between them) is released after
 *   `stalledReserveMs` and the plan goes back to `planned`.
 * @param {ReturnType<typeof context>} ctx
 */
async function recoverInterruptedSends(ctx) {
  const now = ctx.now().getTime();
  const sendDeadline = Number(ctx.market?.sendTimeoutMs ?? 30_000) + MARKET_RULES.sendRecoveryMarginMs;
  const reserved = await ctx.store.listRecoverableReserved({ sendingBefore: new Date(now-sendDeadline).toISOString(),
    idleBefore: new Date(now-MARKET_RULES.stalledReserveMs).toISOString(), limit: 500 });
  let recovered = 0;
  for (const order of reserved) {
    if (sendInFlight(order)) {
      if (now - Date.parse(order.sentAt) <= sendDeadline) continue;
      if (await transition(ctx, order, "unknown", { detail: { reason: "send_interrupted" } })) {
        recovered += 1;
        await fire(ctx.alertOperator, { type: "order_unknown", orderId: order.id, reason: "send_interrupted", idempotencyKey: `geo:order:${order.id}:unknown` });
      }
    } else if (order.stateAt && now - Date.parse(order.stateAt) > MARKET_RULES.stalledReserveMs) {
      if (await transition(ctx, order, "planned", { detail: { reason: "reserve_stalled" },
        ledger: heldReserve(order) > 0 ? [{ kind: "release", amountCny: heldReserve(order), note: "reserve never reached a send" }] : [] })) {
        recovered += 1;
      }
    }
  }
  return recovered;
}

/**
 * Why an order whose money is reserved must not be sent after all: its project was paused, taken away, or given a budget of zero since the
 * reserve. Null when it may go. @param {ReturnType<typeof context>} ctx @param {string} geoProjectId
 * @returns {Promise<"project_missing" | "project_not_active" | "budget_stopped" | null>}
 */
async function sendHold(ctx, geoProjectId) {
  const project = await ctx.store.getProject({ geoProjectId });
  if (!project) return "project_missing";
  if (project.status !== "active") return "project_not_active";
  return budgetStopped(project) ? "budget_stopped" : null;
}

/**
 * Reserve, then send one planned order exactly once.
 * @param {ReturnType<typeof context>} ctx @param {any} project @param {any} order
 * @param {{ balance: number, blocked: Set<string>, candidatesByKey: Map<string, any> }} state
 * @returns {Promise<string>} what happened, for the counts
 */
async function placeOrder(ctx, project, order, state) {
  /** A plan that no longer qualifies is withdrawn, and the next tick plans afresh. @param {string} reason */
  const withdraw = async (reason) => {
    await transition(ctx, order, "cancelled", { detail: { reason: `plan_withdrawn:${reason}` } });
    return reason;
  };
  const article = ctx.store.getOrderArticle ? await ctx.store.getOrderArticle(order) : (await ctx.store.getArticles([order.articleId]))[0];
  if (articleProblems(article).length) return withdraw("article_not_placeable");
  const media = state.candidatesByKey.get(mediaKey(order.mediaType, order.resourceId));
  if (!media || media.priceCny !== order.priceCny) return withdraw("outlet_changed");
  // A plan admitted on a supplemental row's domain check needs a current one when it is sent, not only when it was made.
  if (order.domainFreshRequired && !supplementalDomainFresh(media, ctx.now().getTime())) return withdraw("domain_check_stale");
  if (!currentDomainProof(media)) return "domain_proof_invalid";
  if (state.blocked.has(mediaKey(order.mediaType, order.resourceId))) return withdraw("outlet_unknown_order");
  const sources = await sourcesByDomain(ctx, project.id, mediaSourceDomains(media));
  const { usage } = await domainUsage(ctx, project.id, new Map([[mediaKey(media.mediaType, media.resourceId), media]]));
  // This plan is itself counted in the usage; the cap applies to the others.
  const others = (usage.get(media.domain) ?? 0) - 1;
  if (outletProblems(media, { source: sourceFor(sources, media), domainCount: others }).length) return withdraw("outlet_not_admitted");
  const money = projectMoney(project, await ctx.store.ledgerSums({ geoProjectId: project.id }));
  if ((money.availableCny ?? 0) + MARKET_RULES.epsilonCny < order.reserveCny) return "budget_exhausted";
  if (money.dailyCny != null && (await reservedToday(ctx, project.id)) + order.reserveCny > money.dailyCny + MARKET_RULES.epsilonCny) return "daily_cap_reached";
  if (state.balance + MARKET_RULES.epsilonCny < order.priceCny) return "insufficient_platform_balance";
  if (!ctx.articleBody) return "article_body_unavailable";
  let body;
  try { body = await ctx.articleBody(article, project); } catch { return "article_body_unavailable"; }
  const source = typeof body?.markdown === "string" ? body.markdown : typeof body?.html === "string" ? body.html : null;
  if (source == null) return "article_body_unavailable";
  // What goes out must be what passed review (decision 7: the post-rewrite hash).
  if ((body.sourceDigest ?? sha256Hex(source)) !== article.contentSha256) return "article_changed_since_review";
  // ... and what the gate judged: the declared hash is the run's word, the receipt's is the gate's. A hash the receipt cannot give is
  // no refusal (the article's pass was bound to it when it was granted); one it gives that is not the file's is (M-10).
  const graded = ctx.gradedSha256 ? await ctx.gradedSha256(article, project).catch(() => null) : null;
  if (graded && graded !== (body.sourceDigest ?? sha256Hex(source))) return "article_not_graded_as_sent";
  // The claim references the article carries (flywheel F21) are the platform's own marks, written after the sentences they support:
  // the hash above is of the reviewed file, markers and all, and what goes out is that text with the markers taken off.
  const split = typeof body.markdown === "string" ? splitLeadingTitle(stripGeoClaimReferences(body.markdown)) : null;
  const contentHtml = split ? markdownToHtml(split.body) : stripGeoClaimReferences(String(body.html));
  const title = String(body.title || split?.title || article.title || "").trim().slice(0, 200);
  if (!title) return "article_untitled";
  // A body the client would refuse to send is refused here, before any money
  // is held for it — and the plan is cancelled, not retried every tick.
  if (Buffer.byteLength(contentHtml) > MARKET_RULES.contentMaxBytes) {
    await transition(ctx, order, "cancelled", { detail: { reason: "request_invalid", bytes: Buffer.byteLength(contentHtml) } });
    return "request_invalid";
  }
  const placementLabel = /** @type {keyof typeof GEO_PLACEMENT_LABELS_ZH} */ (article.placementLabel ?? "commercial_cooperation");
  const spans = extractProtectedSpans(htmlToText(contentHtml), { terms: drugTerms(project) });
  const bodySha256 = sha256Hex(contentHtml);
  // The reserve and the send's start are one write, checked against the
  // budget inside it: a cancel or a second placer finds either a planned order
  // or one already in flight, never a reserved one it may still move.
  const reservation = await ctx.store.reserveForSend(order.id, {
    at: ctx.now().toISOString(),
    dayStart: zonedDayStart(ctx.now(), ctx.timeZone).toISOString(),
    reserveDetail: { reserveCny: order.reserveCny, priceCny: order.priceCny, chargeAt: "submit" },
    sendDetail: { title, bodySha256, spans, spanCount: spans.length, terms: drugTerms(project).slice(0, 50) },
    patch: { bodySha256 },
    // What the checks above read, outside any lock: the write reads the article and the project again under its own (M-1).
    articleSha256: article.contentSha256,
  });
  if (!reservation) return "conflict";
  if ("refused" in reservation) {
    // The article stopped being placeable while the file was read (a safety finding opened, it was withdrawn): the plan goes, as at the first check.
    if (reservation.refused === "article_not_placeable") return withdraw("article_not_placeable");
    return reservation.refused;
  }
  const current = reservation.order;
  // A pause or a stop that landed between the reserve and the send (G10h): the money was held under what has just changed and nothing has left,
  // so it is released and the plan waits. The reserve itself is refused for a paused project or a zero budget, in its own transaction; this is
  // the last look before the vendor. A look that cannot be had is not a reason to hold: the reserve's own check was made a moment ago.
  const hold = await sendHold(ctx, project.id).catch(() => null);
  if (hold) {
    await transition(ctx, current, "planned", { detail: { reason: hold },
      ledger: [{ kind: "release", amountCny: order.reserveCny, note: `held before the send: ${hold}` }] });
    return hold;
  }
  /** @type {{ orderNid: string } | null} */
  let answer = null;
  try {
    answer = await ctx.market.send(order.mediaType, {
      resourceId: order.resourceId, title, contentHtml, thirdId: order.id,
      remark: `医学稿件：请勿改动数字、药名、剂量、引用与链接。本稿为${GEO_PLACEMENT_LABELS_ZH[placementLabel]}内容，请按规定标注。`,
    });
  } catch (error) {
    const code = /** @type {any} */ (error)?.code;
    if (code === "media_market_refused") {
      // The vendor's own envelope said no: nothing was created.
      await transition(ctx, current, "cancelled", {
        detail: { reason: "send_refused", vendorMessage: /** @type {any} */ (error).vendorMessage ?? "" },
        ledger: [{ kind: "release", amountCny: order.reserveCny, note: "send refused" }],
      });
      return "refused";
    }
    if (code === "media_market_request_invalid") {
      // This client refused to build the request: nothing left the host, and trying again changes nothing.
      await transition(ctx, current, "cancelled", { detail: { reason: "request_invalid" },
        ledger: [{ kind: "release", amountCny: order.reserveCny, note: "request refused by the client" }] });
      return "request_invalid";
    }
    if (code === "media_market_unreachable" || code === "media_market_unconfigured") {
      // No connection was ever opened (or no key to open one with): provably not sent.
      await transition(ctx, current, "planned", {
        detail: { reason: "send_not_delivered", code },
        ledger: [{ kind: "release", amountCny: order.reserveCny, note: "send not delivered" }],
      });
      return "not_delivered";
    }
    // Anything after an answer existed may have created the order: never resend.
    await transition(ctx, current, "unknown", { detail: { reason: code ?? "send_outcome_unknown" } });
    state.blocked.add(mediaKey(order.mediaType, order.resourceId));
    await fire(ctx.alertOperator, { type: "order_unknown", orderId: order.id, reason: code ?? "send_outcome_unknown", idempotencyKey: `geo:order:${order.id}:unknown` });
    return "unknown";
  }
  state.balance = round2(state.balance - order.priceCny);
  /** @type {Awaited<ReturnType<typeof transition>>} */
  let submitted = null;
  try {
    submitted = await transition(ctx, current, "submitted", { patch: { vendorOrderNid: answer.orderNid },
      detail: { vendorOrderNid: answer.orderNid, mappingVersion: VENDOR_STATUS_MAP.version } });
  } catch {
    // The vendor holds the order and our write of it failed. Its number is the one thing that cannot be found again, so it is kept
    // first, as for a send whose answer came late; the order stays reserved and is declared unknown by the recovery, for an operator
    // to resolve with the number (M-9). The outlet is not sent to again in the meantime, as for any unknown order.
    await keepLateOrderNumber(ctx, order, answer.orderNid).catch(() => {});
    state.blocked.add(mediaKey(order.mediaType, order.resourceId));
    return "unknown";
  }
  if (!submitted) await keepLateOrderNumber(ctx, order, answer.orderNid);
  // Paid content says so: the article's record keeps the label (广告 or 商业合作), and the outlet was asked to carry it.
  await ctx.store.advanceArticleStatus(article.id, ["publishable"], "placed", ctx.now().toISOString(), { placementLabel });
  return "submitted";
}

/**
 * The vendor created an order but ours moved while the send was out (another
 * process declared it unknown), or the write that records it failed (M-9). The
 * order number is never lost: it goes into the order's history first; an
 * `unknown` order is settled by it; anything else is an operator's to look at.
 * The operator is told with the number whatever became of the history write.
 * @param {ReturnType<typeof context>} ctx @param {any} order @param {string} orderNid
 */
async function keepLateOrderNumber(ctx, order, orderNid) {
  /** @type {string | null} */
  let state = null;
  let resolved = false;
  try {
    await ctx.store.annotateOrder(order.id, { at: ctx.now().toISOString(), detail: { phase: "late_send_result", vendorOrderNid: orderNid } });
    const now = await ctx.store.getOrder(order.id);
    state = now?.state ?? null;
    if (now?.state === "unknown") {
      resolved = Boolean(await transition(ctx, now, "submitted", { patch: { vendorOrderNid: orderNid },
        detail: { vendorOrderNid: orderNid, reason: "late_send_result", mappingVersion: VENDOR_STATUS_MAP.version } }));
    }
  } finally {
    // Told whatever happened above: when the order's history cannot be written either, the alert is where the number is kept.
    await fire(ctx.alertOperator, { type: "order_late_send_result", orderId: order.id, vendorOrderNid: orderNid, state: resolved ? "submitted" : state,
      idempotencyKey: `geo:order:${order.id}:late_send_result` });
  }
}

/**
 * Plan and place: for every active project with a budget, plan placements
 * for its publishable articles, then (market configured, orders not stopped)
 * reserve and send up to `sendsPerTick` of them, in all.
 *
 * The projects are served in turn (`listProjectsInTurn`): the one served longest
 * ago first, a page at a time, through all of them or until the tick has made its
 * sends. A tick that stops at its send cap leaves the projects it did not reach
 * at the front of the next, and the ones it served go behind them; so no project
 * is out of the tick for good however many there are, and one with many orders
 * waiting cannot keep the others waiting (M-3). The turns are marked when the tick
 * ends, so the order holds while it pages.
 * @param {MarketDeps} deps
 */
export async function tickOrders(deps) {
  const ctx = context(deps);
  /** @type {{ projects: number, planned: number, withdrawn: number, recovered: number, submitted: number, unknown: number, refused: number,
   *   notDelivered: number, skipped: Record<string, number>, incompleteProjectIds?: string[], incompleteProjectsTruncated?: boolean }} */
  const counts = { projects: 0, planned: 0, withdrawn: 0, recovered: 0, submitted: 0, unknown: 0, refused: 0, notDelivered: 0, skipped: {} };
  const skip = (/** @type {string} */ reason) => { counts.skipped[reason] = (counts.skipped[reason] ?? 0) + 1; };
  const noteIncomplete = (/** @type {string} */ projectId) => {
    counts.incompleteProjectIds ??= [];
    if (counts.incompleteProjectIds.includes(projectId)) return;
    if (counts.incompleteProjectIds.length < 100) counts.incompleteProjectIds.push(projectId);
    else counts.incompleteProjectsTruncated = true;
  };
  const started = ctx.now().toISOString();
  const first = await ctx.store.listProjectsInTurn(MARKET_RULES.projectsPerPage);
  if (!first.length) return counts;
  if (ctx.configured) counts.recovered = await recoverInterruptedSends(ctx);
  // Do not start a new send when the inputs needed by balance attribution or
  // reconciliation cannot be read in full. Recovery above remains independent.
  await ctx.store.listDecisionOrders({ hasVendorNid: true });
  await ctx.store.listDecisionTopups();
  const previousReconciliation = await ctx.store.latestReconciliation();
  if (previousReconciliation) await ctx.store.platformFlowsSince(anchorOf(previousReconciliation).at);
  const candidates = await ctx.store.listCandidateMedia({ maxPriceCny: MARKET_RULES.autoSelectMaxPriceCny, limit: 5_000 });
  const candidatesByKey = new Map(candidates.map((media) => [mediaKey(media.mediaType, media.resourceId), media]));
  const blocked = await blockedOutlets(ctx);
  const stop = ctx.configured ? await stopState(ctx) : { stopped: false };
  /** @type {number | null} */
  let balance = null;
  let sends = 0;
  /** Plan, then send, for one project — under its lock. @param {any} project */
  const work = async (project) => {
    // What the person chose reads before anything is withdrawn, planned or sent: a read that fails stops the project's spending for
    // this tick (the choice may be a skip), and the next tick reads again. Only a project with something to plan or send reads it:
    // the derivation is the page's own and not cheap, and most projects most ticks have nothing.
    /** @type {Awaited<ReturnType<typeof placementChoicesOf>>} */
    let choices = { skippedArticleIds: new Set(), preferredByArticle: new Map() };
    const somethingToDo = (await ctx.store.listPlaceableArticles(project.id, 1, { withoutOrderIn: LIVE_STATES })).length > 0
      || (await ctx.store.listOrders({ geoProjectId: project.id, states: ["planned"], limit: 1 })).length > 0;
    if (somethingToDo) {
      try {
        choices = await placementChoicesOf(ctx, project);
      } catch (error) {
        if (error?.code === 'geo_spine_incomplete') { noteIncomplete(project.id); skip('decision_input_incomplete'); }
        else skip("choices_unavailable");
        return;
      }
    }
    const projectCandidatesByKey=new Map(candidatesByKey);
    await withdrawStalePlans(ctx, project, projectCandidatesByKey, counts, choices);
    // A budget of zero is a stop (G10h): nothing is planned, reserved or sent for the project; a plan made before it waits, and what is
    // already placed runs its course (`setBudget`).
    if (budgetStopped(project)) { skip("budget_stopped"); return; }
    await planProject(ctx, project, candidates, blocked, counts, choices, projectCandidatesByKey);
    if (!ctx.configured) { skip("market_unconfigured"); return; }
    if (stop.stopped) { skip("orders_stopped"); return; }
    const allPlanned = await ctx.store.listDecisionOrders({ geoProjectId: project.id, states: ["planned"] });
    const planned = allPlanned.filter((order) => {
      const media = projectCandidatesByKey.get(mediaKey(order.mediaType, order.resourceId));
      if (media && !currentDomainProof(media)) { skip("domain_proof_invalid"); return false; }
      return true;
    }).slice(0, MARKET_RULES.sendsPerTick);
    for (const order of planned) {
      if (sends >= MARKET_RULES.sendsPerTick) break;
      if (balance == null) {
        try {
          await ensureAnchor(ctx);
          balance = (await ctx.market.balance()).money;
        } catch { skip("balance_unavailable"); break; }
      }
      const state = { balance: /** @type {number} */ (balance), blocked, candidatesByKey:projectCandidatesByKey };
      let outcome;
      try {
        outcome = await placeOrder(ctx, project, order, state);
      } catch (error) {
        // One order's failure (a lost connection, a store refusal) is that
        // order's: the reserve and the send are one write, so nothing is held
        // for it, and the next order goes on.
        outcome = error?.code === 'geo_spine_incomplete' ? 'decision_input_incomplete' : 'error';
        if (outcome === 'decision_input_incomplete') noteIncomplete(project.id);
      }
      balance = state.balance;
      if (["submitted", "unknown", "refused", "not_delivered"].includes(outcome)) sends += 1;
      if (outcome === "submitted") counts.submitted += 1;
      else if (outcome === "unknown") counts.unknown += 1;
      else if (outcome === "refused") counts.refused += 1;
      else if (outcome === "not_delivered") counts.notDelivered += 1;
      else skip(outcome);
    }
  };
  /** The projects whose turn this tick took, for marking when it ends. @type {Set<string>} */
  const served = new Set();
  try {
    let page = first;
    let offset = 0;
    paging: while (page.length) {
      offset += page.length;
      for (const project of page) {
        // The sends are the tick's: once they are made the projects not yet reached keep their place for the next.
        if (sends >= MARKET_RULES.sendsPerTick) break paging;
        if (served.has(project.id)) continue;
        served.add(project.id);
        counts.projects += 1;
        // Placing spends the owner's budget: only while the module is still open to them.
        const owner = ctx.userById ? await ctx.userById(project.userId) : { id: project.userId };
        if (!owner) { skip("owner_missing"); continue; }
        if (!geoAudienceAllows(ctx.config, owner)) { skip("audience_not_allowed"); continue; }
        try {
          const run = await ctx.store.withProjectLock(project.id, () => work(project));
          if (!run.locked) skip("project_busy");
        } catch (error) {
          if (error?.code === 'geo_spine_incomplete') { noteIncomplete(project.id); skip('decision_input_incomplete'); }
          else skip("error");
        }
      }
      if (page.length < MARKET_RULES.projectsPerPage) break;
      page = await ctx.store.listProjectsInTurn(MARKET_RULES.projectsPerPage, { offset });
    }
  } finally {
    // Every project that had its turn goes behind the others, whatever came of it: one that is skipped every tick (its owner is
    // gone, the module is closed to them) must not sit at the front for good.
    try { await ctx.store.markProjectsServed([...served], started); } catch { skip("turns_unrecorded"); }
  }
  return counts;
}

// --------------------------------------------------------------------- poll

/**
 * Apply one vendor row to one order. Returns the order as it now stands.
 * @param {ReturnType<typeof context>} ctx @param {any} order @param {ReturnType<typeof import("./mediaMarketClient.mjs").normalizeOrderRow> & {}} info
 * @param {Record<string, number>} counts
 */
async function applyVendorStatus(ctx, order, info, counts) {
  let current = order;
  if (info.priceCny != null && current.priceCny != null && Math.abs(info.priceCny - current.priceCny) > MARKET_RULES.epsilonCny) {
    await ctx.store.annotateOrder(current.id, { at: ctx.now().toISOString(), detail: { phase: "price_changed", from: current.priceCny, to: info.priceCny }, patch: { priceCny: info.priceCny } });
    current = { ...current, priceCny: info.priceCny };
  }
  const mapped = info.status == null ? undefined : VENDOR_STATUS_MAP.map[/** @type {keyof typeof VENDOR_STATUS_MAP.map} */ (info.status)];
  const move = async (/** @type {string} */ to, /** @type {Record<string, any>} */ detail = {}, /** @type {Record<string, any>} */ patch = {}) => {
    const moved = await transition(ctx, current, to, { detail: { vendorStatus: info.status, mappingVersion: VENDOR_STATUS_MAP.version, ...detail }, patch });
    if (moved) { counts.transitions += 1; current = moved; }
  };
  const vendorNotes = { rejectionInfo: info.rejectionInfo || undefined, refundInfo: info.refundInfo || undefined, rewriteInfo: info.rewriteInfo || undefined };
  if (mapped === undefined) {
    // A status the mapping does not know is a question for a human, not a guess.
    if (current.state !== "problem" && ORDER_TRANSITIONS[/** @type {keyof typeof ORDER_TRANSITIONS} */ (current.state)]?.includes("problem")) {
      await move("problem", { reason: "unmapped_vendor_status" });
      counts.unmapped += 1;
    }
    return current;
  }
  if (mapped === "submitted") {
    if (["accepted", "published", "verified", "settled"].includes(current.state)) await move("problem", { reason: "vendor_status_regressed" });
  } else if (mapped === "accepted") {
    if (current.state === "submitted") await move("accepted", vendorNotes);
    else if (current.state === "cancelled") await move("problem", { reason: "cancel_not_honoured" });
  } else if (mapped === "published") {
    if (["submitted", "accepted"].includes(current.state) && info.orderUrl) {
      await move("published", { orderUrl: info.orderUrl }, { publishedUrl: info.orderUrl });
    } else if (["published", "verified", "settled"].includes(current.state) && info.orderUrl && info.orderUrl !== current.publishedUrl) {
      await ctx.store.annotateOrder(current.id, { at: ctx.now().toISOString(), detail: { phase: "url_changed", from: current.publishedUrl, to: info.orderUrl }, patch: { publishedUrl: info.orderUrl } });
      current = { ...current, publishedUrl: info.orderUrl };
    } else if (current.state === "cancelled") {
      await move("problem", { reason: "cancel_not_honoured" });
    }
  } else if (mapped === "rejected") {
    if (["submitted", "accepted"].includes(current.state)) await move("rejected", vendorNotes);
    else if (["published", "verified", "settled"].includes(current.state)) await move("problem", { reason: "withdrawn_by_outlet", ...vendorNotes });
  } else if (mapped === "problem") {
    if (["submitted", "accepted", "published", "verified", "settled", "rejected", "cancelled"].includes(current.state)) await move("problem", { reason: "vendor_after_sale", ...vendorNotes });
  }
  return current;
}

/**
 * Which pending arrivals the balance certainly holds. `surplus` is what the
 * balance holds beyond every counted flow; `items` are the credits that may
 * account for it (requested top-ups, refunds expected or flagged). An item is
 * certain when every combination of items that adds up to the surplus
 * contains it — a paid top-up is never mistaken for a refund of a different
 * amount, nor a refund for a top-up. When no combination adds up and the
 * surplus covers all of them, all arrived (and the rest is the
 * reconciliation's to explain); otherwise nothing is certain yet.
 * @template {{ amountCny: number }} T @param {T[]} items @param {number} surplus @returns {T[]}
 */
export function certainArrivals(items, surplus) {
  const eps = MARKET_RULES.epsilonCny;
  const candidates = items.filter((item) => item.amountCny > eps);
  if (surplus <= eps || !candidates.length) return [];
  const total = candidates.reduce((sum, item) => sum + item.amountCny, 0);
  if (candidates.length <= MARKET_RULES.arrivalsExactMax) {
    /** @type {Set<number> | null} */
    let common = null;
    for (let mask = 1; mask < 1 << candidates.length; mask += 1) {
      let sum = 0;
      for (let index = 0; index < candidates.length; index += 1) if (mask & (1 << index)) sum += candidates[index].amountCny;
      if (Math.abs(sum - surplus) > eps) continue;
      const members = new Set(candidates.map((_, index) => index).filter((index) => mask & (1 << index)));
      common = common == null ? members : new Set([...common].filter((index) => members.has(index)));
    }
    if (common) return [...common].map((index) => candidates[index]);
  }
  return surplus + eps >= total ? candidates : [];
}

/**
 * Settle what the balance shows arrived: requested top-ups first, then
 * refunds — a refund only when the vendor also flagged it (`is_refund=1`).
 * @param {ReturnType<typeof context>} ctx
 * @param {{ flagged?: Map<string, { order: any, amountCny: number }>, confirmRefunds?: boolean, amounts?: Map<string, number> }} [options]
 *   `flagged`: orders the vendor flagged this tick; `amounts`: an operator's paid amount for a top-up
 */
async function resolveArrivals(ctx, { flagged = new Map(), confirmRefunds = true, amounts = new Map() } = {}) {
  const anchor = await ensureAnchor(ctx);
  const { money } = await ctx.market.balance();
  const { expected } = await expectedBalance(ctx, anchor);
  const surplus = round2(money - expected);
  const topups = await ctx.store.listDecisionTopups();
  const refundable = (await ctx.store.listDecisionOrders({ states: [...POLL_STATES], hasVendorNid: true }))
    .filter((order) => ["rejected", "cancelled"].includes(order.state) || order.refundSeenAt || flagged.has(order.id));
  const items = [
    ...topups.map((topup) => ({ kind: "topup", id: topup.id, amountCny: amounts.get(topup.id) ?? topup.amountCny ?? 0, row: topup })),
    ...refundable.map((order) => ({ kind: "refund", id: order.id, amountCny: flagged.get(order.id)?.amountCny ?? order.priceCny ?? 0, row: order })),
  ];
  const certain = certainArrivals(items, surplus);
  const at = ctx.now().toISOString();
  /** @type {{ topupsConfirmed: string[], refunded: string[], pending: typeof items, balance: number, surplus: number }} */
  const result = { topupsConfirmed: [], refunded: [], pending: items.filter((item) => !certain.includes(item)), balance: money, surplus };
  for (const item of certain.filter((entry) => entry.kind === "topup")) {
    if (await ctx.store.updateTopup(item.id, { from: "requested", to: "confirmed", at, amountCny: item.amountCny, balanceAfter: money })) {
      result.topupsConfirmed.push(item.id);
    }
  }
  if (!confirmRefunds) return result;
  for (const item of certain.filter((entry) => entry.kind === "refund")) {
    const order = item.row;
    if (!flagged.has(order.id) && !order.refundSeenAt) { result.pending.push(item); continue; }
    const ledger = order.settledCny != null
      ? [{ kind: "refund", amountCny: round2(Math.min(item.amountCny, order.settledCny)) }]
      : heldReserve(order) > 0 ? [{ kind: "release", amountCny: heldReserve(order), note: "refund confirmed" }] : [];
    const moved = await transition(ctx, order, "refunded", { detail: { amountCny: item.amountCny, evidence: "is_refund_and_balance", surplus }, ledger });
    if (moved) result.refunded.push(order.id);
  }
  return result;
}

/**
 * Refunds the vendor flagged but the balance does not show yet: noted once,
 * and an operator told after the escalation window.
 * @param {ReturnType<typeof context>} ctx @param {Map<string, { order: any, amountCny: number }>} flagged @param {Set<string>} refunded
 */
async function notePendingRefunds(ctx, flagged, refunded) {
  const now = ctx.now();
  let pending = 0;
  for (const { order, amountCny } of flagged.values()) {
    if (refunded.has(order.id)) continue;
    pending += 1;
    const events = await ctx.store.listOrderEvents(order.id, 500);
    const seen = events.find((event) => event.detail?.phase === "refund_seen");
    if (!seen) {
      await ctx.store.annotateOrder(order.id, { at: now.toISOString(), detail: { phase: "refund_seen", amountCny } });
    } else if (now.getTime() - Date.parse(seen.at) > MARKET_RULES.refundEscalationDays * DAY && !events.some((event) => event.detail?.phase === "refund_escalated")) {
      await ctx.store.annotateOrder(order.id, { at: now.toISOString(), detail: { phase: "refund_escalated", amountCny } });
      await fire(ctx.alertOperator, { type: "refund_not_in_balance", orderId: order.id, amountCny, idempotencyKey: `geo:order:${order.id}:refund_escalated` });
    }
  }
  return pending;
}

/** The re-announcement schedule of an unknown order, from the server's config (keys in `config.mjs`). @param {Record<string, any>} config */
export function unknownOrderSchedule(config = {}) {
  const positive = (/** @type {unknown} */ value, /** @type {number} */ fallback) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback);
  return {
    realertMs: positive(config.geoUnknownOrderRealertHours, 6) * HOUR,
    ownerAfterMs: positive(config.geoUnknownOrderOwnerAfterHours, 24) * HOUR,
    rechecksMax: Math.floor(positive(config.geoUnknownOrderRechecksMax, 6)),
  };
}

/**
 * How many times an unknown order of this age should have been announced again: once at `realertMs`, then at every doubling of it
 * (T, 2T, 4T, …), so the interval grows and the count is floor(log2(age/T)) + 1 from T on. Pure.
 * @param {number} ageMs @param {number} realertMs
 */
export function unknownOrderAnnouncementsDue(ageMs, realertMs) {
  if (!(ageMs >= realertMs) || !(realertMs > 0)) return 0;
  return Math.floor(Math.log2(ageMs / realertMs)) + 1;
}

/**
 * Every order whose send outcome is unknown, told again and checked again (E2 Liveness-4, E7 C-23). Before, one alert went out when
 * the order became unknown, and the order — its money counted out, its outlet blocked for every project — waited for an operator with
 * nothing more said. Now, each pass:
 *
 * - the operators are alerted again when one more announcement is due (`unknownOrderAnnouncementsDue`: T, 2T, 4T, … after the order
 *   became unknown, T = `geoUnknownOrderRealertHours`), each under its own idempotency key;
 * - once the order is older than `geoUnknownOrderOwnerAfterHours`, the project's owner is told too, once, in their inbox;
 * - with each new announcement, where the order's number at the vendor is known (on the order, or in its history from a late answer),
 *   the vendor's status is read — at most `geoUnknownOrderRechecksMax` times — and an order the vendor has for this outlet is settled
 *   as submitted, as an operator would (`resolveUnknownOrder`);
 * - the age of the oldest unknown order is the gauge `open_science_geo_unknown_order_oldest_age_seconds`.
 *
 * Every announcement and check is written into the order's history (`unknown_reannounced`, `unknown_owner_told`, `unknown_rechecked`),
 * which is what is counted, so a restart neither repeats nor forgets one.
 * @param {ReturnType<typeof context>} ctx
 */
async function escalateUnknown(ctx) {
  const schedule = unknownOrderSchedule(ctx.config);
  const now = ctx.now();
  const orders = await ctx.store.listOrders({ states: ["unknown"], limit: 500 });
  let oldest = 0;
  let announced = 0;
  let resolved = 0;
  for (const order of orders) {
    // Since when it is unknown: its last move into the state (an annotation is no move), as the store's `stateAt` reads it.
    const events = await ctx.store.listOrderEvents(order.id, 500);
    const entered = [...events].reverse().find((event) => event.toState === "unknown" && event.fromState !== "unknown");
    const since = Date.parse(entered?.at ?? order.stateAt ?? order.createdAt ?? now.toISOString());
    const age = Math.max(0, now.getTime() - since);
    oldest = Math.max(oldest, age);
    const history = events.filter((event) => Date.parse(event.at) >= since);
    const phase = (/** @type {string} */ name) => history.filter((event) => event.detail?.phase === name);
    const done = phase("unknown_reannounced").length;
    const due = unknownOrderAnnouncementsDue(age, schedule.realertMs);
    if (done >= due) continue;
    const level = done + 1;
    const at = now.toISOString();
    // The number the vendor gave, on the order or kept from a late answer, and a bounded re-check with it.
    const nid = order.vendorOrderNid ?? [...history].reverse().find((event) => event.detail?.vendorOrderNid)?.detail?.vendorOrderNid ?? null;
    if (!nid) recordUnknownOrderRecheck("skipped_no_order_number");
    else if (ctx.configured && phase("unknown_rechecked").length < schedule.rechecksMax) {
      let outcome = "still_unknown";
      try {
        const [info] = await ctx.market.orderInfo(order.mediaType, [String(nid)]);
        if (info && (!info.resourceId || info.resourceId === order.resourceId)) {
          const moved = await transition(ctx, order, "submitted", { patch: { vendorOrderNid: String(nid) },
            detail: { resolvedBy: "auto_recheck", vendorOrderNid: String(nid), reason: "unknown_recheck" } });
          if (moved) { outcome = "resolved"; resolved += 1; }
        }
      } catch { outcome = "failed"; }
      recordUnknownOrderRecheck(outcome);
      if (outcome === "resolved") continue;
      await ctx.store.annotateOrder(order.id, { at, detail: { phase: "unknown_rechecked", outcome }, expectState: "unknown" });
    }
    if (await fire(ctx.alertOperator, { type: "order_unknown", orderId: order.id, reason: "still_unknown", level, amountCny: order.priceCny ?? order.reserveCny ?? null,
      idempotencyKey: `geo:order:${order.id}:unknown:${level}` })) recordUnknownOrderAnnouncement("operator");
    const noted = await ctx.store.annotateOrder(order.id, { at, detail: { phase: "unknown_reannounced", level, ageHours: Math.floor(age / HOUR) }, expectState: "unknown" });
    if (noted) announced += 1;
    if (age >= schedule.ownerAfterMs && !phase("unknown_owner_told").length) {
      if (await fire(ctx.notify, { type: "order_unknown", userId: order.userId, geoProjectId: order.geoProjectId, orderId: order.id,
        idempotencyKey: `geo:order:${order.id}:unknown:owner` })) recordUnknownOrderAnnouncement("project_owner");
      await ctx.store.annotateOrder(order.id, { at, detail: { phase: "unknown_owner_told" }, expectState: "unknown" });
    }
  }
  setOldestUnknownOrderAge(oldest / 1000);
  return { orders: orders.length, announced, resolved, oldestSeconds: Math.floor(oldest / 1000) };
}

/**
 * One order move through the table and the store, as every tick makes it (`transition`): `null` when another writer moved it first,
 * or when the one-live-order-per-article index refused it (recorded on the order, operators told — E7 C-22).
 * @param {MarketDeps} deps @param {any} order @param {string} to @param {{ detail?: Record<string, any>, patch?: Record<string, any> }} [change]
 */
export async function moveOrder(deps, order, to, change = {}) {
  return transition(context(deps), order, to, change);
}

/**
 * Operator view and tests: the unknown-order escalation on its own (it also runs inside every poll, `tickPoll`).
 * @param {MarketDeps} deps
 */
export async function tickUnknownOrders(deps) {
  return escalateUnknown(context(deps));
}

/**
 * Read the vendor's status of every order it may still change, map it, and
 * act on the windows: unaccepted for 24 h → withdraw; accepted but not
 * published for 10 days → a problem for an operator.
 * @param {MarketDeps} deps
 */
export async function tickPoll(deps) {
  const ctx = context(deps);
  if (!ctx.configured) return { skipped: "market_unconfigured" };
  const counts = { polled: 0, transitions: 0, missing: 0, unmapped: 0, refunds: 0, pendingRefunds: 0, topupsConfirmed: 0, withdrawn: 0, windowProblems: 0,
    recovered: 0, errors: 0, unknownAnnounced: 0, unknownResolved: 0 };
  counts.recovered = await recoverInterruptedSends(ctx);
  // An order whose send outcome is unknown is told again, wider, and re-checked where its number is known (E2 Liveness-4, E7 C-23). A
  // failure here is counted and leaves the rest of the poll as it was.
  try {
    const escalated = await escalateUnknown(ctx);
    counts.unknownAnnounced = escalated.announced;
    counts.unknownResolved = escalated.resolved;
  } catch { counts.errors += 1; }
  const now = ctx.now();
  const afterSale = now.getTime() - MARKET_RULES.afterSaleDays * DAY;
  const orders = (await ctx.store.listDecisionOrders({ states: [...POLL_STATES], hasVendorNid: true }))
    .filter((order) => order.state !== "settled" || Date.parse(order.stateAt ?? order.updatedAt) >= afterSale);
  /** @type {Map<string, { order: any, amountCny: number }>} */
  const flagged = new Map();
  for (const mediaType of MEDIA_TYPES) {
    const mine = orders.filter((order) => order.mediaType === mediaType);
    for (let index = 0; index < mine.length; index += 50) {
      const batch = mine.slice(index, index + 50);
      let rows;
      try { rows = await ctx.market.orderInfo(mediaType, batch.map((order) => order.vendorOrderNid)); } catch { counts.errors += 1; continue; }
      const byNid = new Map(rows.map((row) => [row.orderNid, row]));
      for (const order of batch) {
        counts.polled += 1;
        const info = byNid.get(order.vendorOrderNid);
        if (!info) { counts.missing += 1; continue; }
        try {
          const current = await applyVendorStatus(ctx, order, info, counts);
          if (info.isRefund && !["refunded", "lost"].includes(current.state)) {
            flagged.set(current.id, { order: current, amountCny: info.priceCny ?? current.priceCny ?? 0 });
          }
        } catch { counts.errors += 1; }
      }
    }
  }
  try {
    const arrivals = await resolveArrivals(ctx, { flagged });
    counts.refunds += arrivals.refunded.length;
    counts.topupsConfirmed = arrivals.topupsConfirmed.length;
    counts.pendingRefunds += await notePendingRefunds(ctx, flagged, new Set(arrivals.refunded));
  } catch (error) {
    // Capacity means the balance attribution was not evaluated completely;
    // keep its code for the worker rather than reporting a successful poll.
    if (error?.code === 'geo_spine_incomplete') throw error;
    counts.errors += 1;
  }
  // Windows.
  const events = async (/** @type {any} */ order) => ctx.store.listOrderEvents(order.id, 500);
  // Withdrawn or rejected, and no refund in sight after the escalation window:
  // the reserve stays held (no money is assumed back) and an operator is told once.
  const awaiting = await ctx.store.listDecisionOrders({ states: ["rejected", "cancelled"], hasVendorNid: true });
  for (const order of awaiting) {
    if (!order.stateAt || now.getTime() - Date.parse(order.stateAt) <= MARKET_RULES.refundEscalationDays * DAY) continue;
    if ((await events(order)).some((event) => event.detail?.phase === "refund_escalated")) continue;
    await ctx.store.annotateOrder(order.id, { at: now.toISOString(), detail: { phase: "refund_escalated", reason: "no_refund_flag" } });
    await fire(ctx.alertOperator, { type: "refund_overdue", orderId: order.id, idempotencyKey: `geo:order:${order.id}:refund_escalated` });
  }
  const stale = await ctx.store.listDecisionOrders({ states: ["submitted", "accepted"] });
  for (const order of stale) {
    if (order.state === "submitted" && order.submittedAt && now.getTime() - Date.parse(order.submittedAt) > MARKET_RULES.unacceptedWindowHours * HOUR) {
      if ((await events(order)).some((event) => event.detail?.phase === "auto_cancel")) continue;
      let outcome = "cancelled";
      try { await ctx.market.cancelOrder(order.mediaType, order.vendorOrderNid); } catch (error) { outcome = /** @type {any} */ (error)?.code ?? "failed"; }
      await ctx.store.annotateOrder(order.id, { at: now.toISOString(), detail: { phase: "auto_cancel", window: "unaccepted_24h", outcome } });
      if (outcome === "cancelled" && await transition(ctx, order, "cancelled", { detail: { reason: "unaccepted_24h" } })) counts.withdrawn += 1;
    } else if (order.state === "accepted" && order.acceptedAt && now.getTime() - Date.parse(order.acceptedAt) > MARKET_RULES.unpublishedWindowDays * DAY) {
      let outcome = "cancelled";
      try { await ctx.market.cancelOrder(order.mediaType, order.vendorOrderNid); } catch (error) { outcome = /** @type {any} */ (error)?.code ?? "failed"; }
      if (await transition(ctx, order, "problem", { detail: { reason: "unpublished_10d", cancel: outcome } })) {
        counts.windowProblems += 1;
        await fire(ctx.alertOperator, { type: "order_unpublished", orderId: order.id, idempotencyKey: `geo:order:${order.id}:unpublished` });
      }
    }
  }
  return counts;
}

// ------------------------------------------------------------------ verify

/** The latest checkpoint due and not yet done, or null. @param {any} order @param {Date} now */
export function dueCheckpoint(order, now) {
  if (!order.publishedAt || !order.publishedUrl) return null;
  const published = Date.parse(order.publishedAt);
  const done = new Set((order.checks ?? []).map((check) => check.checkpoint));
  let due = null;
  for (const hours of MARKET_RULES.verifyCheckpointsHours) {
    if (now.getTime() >= published + hours * HOUR && !done.has(`${hours}h`)) due = `${hours}h`;
  }
  // A later checkpoint done means the earlier ones are past.
  if (due && [...done].some((label) => Number.parseInt(label, 10) > Number.parseInt(due, 10))) return null;
  return due;
}

/**
 * File one appeal, once per reason per order.
 * @param {ReturnType<typeof context>} ctx @param {any} order @param {"text_changed" | "domain_mismatch" | "unreachable"} reason
 * @param {string} info @param {string} checkpoint
 */
async function fileAppeal(ctx, order, reason, info, checkpoint) {
  if (order.appeal?.reason === reason && order.appeal?.result === "filed") return order.appeal;
  const titleId = reason === "unreachable" ? APPEAL_REASONS.linkUnreachable : APPEAL_REASONS.resultMismatch;
  const windowClosed = ctx.now().getTime() > Date.parse(order.publishedAt) + MARKET_RULES.autoConfirmHours * HOUR;
  const appeal = { reason, titleId, checkpoint, filedAt: ctx.now().toISOString(), windowClosed, result: "filed", vendorMessage: "" };
  try {
    const answer = await ctx.market.appeal(order.mediaType, order.vendorOrderNid, { titleId, info });
    appeal.vendorMessage = answer.msg ?? "";
  } catch (error) {
    appeal.result = /** @type {any} */ (error)?.code === "media_market_refused" ? "refused" : "failed";
    appeal.vendorMessage = /** @type {any} */ (error)?.vendorMessage ?? "";
  }
  return appeal;
}

/**
 * Settle a verified order at the vendor's final price, releasing the rest of
 * the reserve in the same write; a price above the reserve is a problem.
 * @param {ReturnType<typeof context>} ctx @param {any} order
 */
async function settleOrder(ctx, order) {
  const price = order.priceCny ?? 0;
  if (order.settledCny != null) return transition(ctx, order, "settled", { detail: { reason: "already_settled" } });
  if (price > (order.reserveCny ?? 0) + MARKET_RULES.epsilonCny) {
    const moved = await transition(ctx, order, "problem", { detail: { reason: "price_above_reserve", priceCny: price, reserveCny: order.reserveCny } });
    await fire(ctx.alertOperator, { type: "price_above_reserve", orderId: order.id, priceCny: price, reserveCny: order.reserveCny, idempotencyKey: `geo:order:${order.id}:price` });
    return moved;
  }
  const remainder = round2((order.reserveCny ?? 0) - price);
  return transition(ctx, order, "settled", {
    patch: { settledCny: price },
    detail: { priceCny: price },
    ledger: [{ kind: "settle", amountCny: price }, ...(remainder > 0 ? [{ kind: "release", amountCny: remainder, note: "settlement remainder" }] : [])],
  });
}

/**
 * What the first verification of an order records beside its settlement: the outlet's tally of placements per engine and the
 * article's move to published. Each is its own try, counted and never allowed to stop the other or the settlement; the article's
 * move is a compare-and-set and so can be made again.
 * @param {ReturnType<typeof context>} ctx @param {any} order @param {Date} now @param {Record<string, number>} counts
 */
async function afterFirstVerification(ctx, order, now, counts) {
  try {
    const project = await ctx.store.getProject({ geoProjectId: order.geoProjectId });
    for (const engine of project?.engines ?? []) {
      await ctx.store.incrementMediaOutcome({ mediaType: order.mediaType, resourceId: order.resourceId, engine, placed: 1, at: now.toISOString() });
    }
  } catch { counts.errors += 1; }
  try {
    await ctx.store.advanceArticleStatus(order.articleId, ["publishable", "placed"], "published", now.toISOString());
  } catch { counts.errors += 1; }
}

/**
 * Settle every verified order that still holds its reserve: a settlement that failed after the order became verified (a store
 * fault between the two writes) is finished here, whatever its age - an order is verified for as long as it is unsettled, the
 * checkpoints do not settle it, and the verify list stops reaching it after a week (M-2). `settleOrder` is a compare-and-set,
 * so an order another process settled meanwhile is left as it is.
 * @param {ReturnType<typeof context>} ctx @param {Record<string, number>} counts
 */
async function settleVerifiedOrders(ctx, counts) {
  const stranded = (await ctx.store.listDecisionOrders({ states: ["verified"], hasVendorNid: true })).filter((order) => order.settledCny == null);
  for (const order of stranded) {
    try {
      const settled = await settleOrder(ctx, order);
      if (settled?.state === "settled") { counts.settled += 1; counts.recovered += 1; }
      await ctx.store.advanceArticleStatus(order.articleId, ["publishable", "placed"], "published", ctx.now().toISOString());
    } catch { counts.errors += 1; }
  }
}

/**
 * Check one published order at one checkpoint.
 * @param {ReturnType<typeof context>} ctx @param {any} order @param {string} checkpoint @param {Record<string, number>} counts
 */
async function verifyOrder(ctx, order, checkpoint, counts) {
  const now = ctx.now();
  const events = await ctx.store.listOrderEvents(order.id, 500);
  const sent = [...events].reverse().find((event) => event.detail?.phase === "send_started");
  const spans = Array.isArray(sent?.detail?.spans) ? sent.detail.spans : [];
  const [media] = await ctx.store.getMediaRows(order.mediaType, [order.resourceId]);
  /** @type {Record<string, any>} */
  const check = { checkpoint, at: now.toISOString(), url: order.publishedUrl };
  try {
    const read = await /** @type {any} */ (ctx.webReader).read(order.publishedUrl, { signal: AbortSignal.timeout(MARKET_RULES.pageReadTimeoutMs) });
    const finalUrl = read?.receipt?.finalUrl ?? order.publishedUrl;
    const comparison = compareProtectedSpans(spans, String(read?.text ?? ""));
    Object.assign(check, {
      reachable: true, httpStatus: read?.receipt?.status ?? null, finalUrl,
      domainMatch: Boolean(media?.domain) && registrableDomain(hostOf(finalUrl)) === media.domain,
      protectedTotal: comparison.protectedTotal, protectedMatched: comparison.protectedMatched, missing: comparison.missing.slice(0, 20),
      fetchedSha256: read?.receipt?.sha256 ?? null,
    });
  } catch (error) {
    Object.assign(check, { reachable: false, errorCode: /** @type {any} */ (error)?.code ?? "failed" });
  }
  const checks = [...(order.checks ?? []).filter((item) => item.checkpoint !== checkpoint), check].slice(-20);
  counts.checked += 1;
  /** @type {"text_changed" | "domain_mismatch" | "unreachable" | null} */
  let failure = null;
  if (!check.reachable) failure = checkpoint === "1h" ? null : "unreachable";
  else if (!check.domainMatch) failure = "domain_mismatch";
  else if (check.missing.length) failure = "text_changed";
  const lastProblem = [...events].reverse().find((event) => event.toState === "problem" && event.fromState !== "problem");
  if (!check.reachable && !failure) {
    // At +1 h a page may simply not be live yet: noted, judged at +24 h.
    await ctx.store.annotateOrder(order.id, { at: now.toISOString(), detail: { phase: "check", check }, patch: { checks } });
    return;
  }
  if (failure) {
    counts.failed += 1;
    const info = failure === "text_changed"
      ? `发布正文与交稿不一致：${check.missing.slice(0, 8).map((item) => `“${item.text}”`).join("、")}`.slice(0, 900)
      : failure === "domain_mismatch" ? `发布链接不在该媒体的域名 ${media?.domain ?? ""} 上：${check.finalUrl ?? order.publishedUrl}` : "时效内链接打不开";
    const appeal = await fileAppeal(ctx, order, failure, info, checkpoint);
    if (appeal.result === "filed") counts.appeals += 1;
    const firstTime = !(order.state === "problem" && lastProblem?.detail?.reason === failure);
    if (order.state === "problem") {
      await ctx.store.annotateOrder(order.id, { at: now.toISOString(), detail: { phase: "check", check, reason: failure }, patch: { checks, appeal } });
    } else {
      await transition(ctx, order, "problem", { detail: { reason: failure, checkpoint }, patch: { checks, appeal } });
    }
    if (failure === "domain_mismatch" && firstTime) {
      await fire(ctx.alertOperator, { type: "published_off_domain", orderId: order.id, url: check.finalUrl ?? order.publishedUrl,
        idempotencyKey: `geo:order:${order.id}:off_domain` });
    }
    if (failure === "text_changed" && firstTime) {
      const incidents = await ctx.store.incrementMediaFlag(order.mediaType, order.resourceId, "editIncidents");
      if (Number(incidents) >= 3) {
        await ctx.store.updateMediaFlags({ mediaType: order.mediaType, resourceId: order.resourceId, blacklisted: true, blacklistReason: "repeated_text_changes" });
      }
      await fire(ctx.notify, {
        kind: "safety", type: "published_text_changed", userId: order.userId, geoProjectId: order.geoProjectId, orderId: order.id,
        articleId: order.articleId, mediaName: media?.name ?? "", publishedUrl: order.publishedUrl,
        changed: check.missing.slice(0, 5).map((item) => item.text), idempotencyKey: `geo:order:${order.id}:text_changed`,
      });
    }
    return;
  }
  counts.passed += 1;
  if (order.state === "published" || (order.state === "problem" && VERIFICATION_PROBLEMS.has(lastProblem?.detail?.reason))) {
    const firstVerification = !events.some((event) => event.toState === "verified" && event.fromState !== "verified");
    const verified = await transition(ctx, order, "verified", { detail: { checkpoint }, patch: { checks } });
    if (!verified) return;
    // The money first. A verified order holds its reserve until it is settled, and the bookkeeping beside it (the outlet's tally,
    // the article's status) used to run between the two writes: one fault there stranded the order verified with its reserve held
    // and its spend unrecorded (M-2). The settlement is attempted before them; they run once whatever it did, each on its own, and a
    // settlement that failed is finished by the next tick (`settleVerifiedOrders`).
    try {
      const settled = await settleOrder(ctx, verified);
      if (settled?.state === "settled") counts.settled += 1;
    } finally {
      if (firstVerification) await afterFirstVerification(ctx, verified, now, counts);
    }
    return;
  }
  await ctx.store.annotateOrder(order.id, { at: now.toISOString(), detail: { phase: "check", check }, patch: { checks } });
}

/**
 * Post-publication checks at +1 h, +24 h and +48 h, through the platform's
 * web reader: the page is on the outlet's domain, reachable, and carries every
 * protected span that was sent, byte for byte.
 * @param {MarketDeps} deps
 */
export async function tickVerify(deps) {
  const ctx = context(deps);
  const counts = { due: 0, checked: 0, passed: 0, failed: 0, appeals: 0, settled: 0, recovered: 0, errors: 0 };
  // Money before pages: a verified order that was never settled needs no reader to be.
  try { await settleVerifiedOrders(ctx, counts); } catch { counts.errors += 1; }
  if (!ctx.webReader) return { ...counts, skipped: "web_reader_unavailable" };
  const now = ctx.now();
  // Checkpoints end at +48 h; a week of slack covers a verifier that was down.
  const orders = await ctx.store.listDecisionOrders({ states: ["published", "verified", "settled", "problem"], hasVendorNid: true,
    updatedSince: new Date(now.getTime() - 7 * DAY).toISOString() });
  const due = orders.map((order) => ({ order, checkpoint: dueCheckpoint(order, now) })).filter((item) => item.checkpoint);
  counts.due = due.length;
  for (const { order, checkpoint } of due.slice(0, MARKET_RULES.verifyPerTick)) {
    // One order's check failing (a store hiccup, a page that breaks the reader) is that order's alone.
    try { await verifyOrder(ctx, order, /** @type {string} */ (checkpoint), counts); } catch { counts.errors += 1; }
  }
  return counts;
}

// --------------------------------------------------------------- reconcile

/**
 * The subset of `items` whose amounts sum to `target` (within a cent), or
 * null. Exhaustive up to twelve items, greedy beyond.
 * @template {{ amountCny: number }} T @param {T[]} items @param {number} target @returns {T[] | null}
 */
function subsetSum(items, target) {
  const eps = MARKET_RULES.epsilonCny;
  if (Math.abs(target) <= eps) return [];
  if (items.length <= 12) {
    for (let mask = 1; mask < 1 << items.length; mask += 1) {
      const chosen = items.filter((_, index) => mask & (1 << index));
      if (Math.abs(chosen.reduce((total, item) => total + item.amountCny, 0) - target) <= eps) return chosen;
    }
    return null;
  }
  const chosen = [];
  let left = target;
  for (const item of [...items].sort((a, b) => b.amountCny - a.amountCny)) {
    if (item.amountCny <= left + eps) { chosen.push(item); left -= item.amountCny; }
  }
  return Math.abs(left) <= eps ? chosen : null;
}

/**
 * The daily three-way reconciliation: our orders ↔ the vendor's order info ↔
 * the balance, and every project's ledger ↔ its orders. A residual the open
 * orders cannot explain, or a project whose ledger disagrees with its orders,
 * is a mismatch: new orders stop until an operator clears it.
 * @param {MarketDeps} deps
 */
export async function tickReconcile(deps) {
  const ctx = context(deps);
  if (!ctx.configured) return { skipped: "market_unconfigured" };
  const now = ctx.now();
  const day = zonedDay(now, ctx.timeZone);
  const latest = await ctx.store.latestReconciliation();
  if (!latest) {
    const anchor = await ensureAnchor(ctx);
    return { status: "ok", opening: true, day: anchor.day, balance: anchor.balance };
  }
  const anchor = anchorOf(latest);
  // Our orders against the vendor's view of them.
  const counts = { polled: 0, transitions: 0, missing: 0, unmapped: 0, refunds: 0, pendingRefunds: 0, errors: 0 };
  const recent = now.getTime() - 2 * DAY;
  const orders = (await ctx.store.listDecisionOrders({ hasVendorNid: true }))
    .filter((order) => POLL_STATES.includes(order.state) || Date.parse(order.updatedAt) >= recent);
  const missing = [];
  const priceMismatch = [];
  /** @type {Map<string, { order: any, amountCny: number }>} */
  const flagged = new Map();
  for (const mediaType of MEDIA_TYPES) {
    const mine = orders.filter((order) => order.mediaType === mediaType);
    for (let index = 0; index < mine.length; index += 50) {
      const batch = mine.slice(index, index + 50);
      let rows;
      try { rows = await ctx.market.orderInfo(mediaType, batch.map((order) => order.vendorOrderNid)); } catch { counts.errors += 1; continue; }
      const byNid = new Map(rows.map((row) => [row.orderNid, row]));
      for (const order of batch) {
        counts.polled += 1;
        const info = byNid.get(order.vendorOrderNid);
        if (!info) { missing.push(order.id); continue; }
        if (info.priceCny != null && order.priceCny != null && Math.abs(info.priceCny - order.priceCny) > MARKET_RULES.epsilonCny) {
          priceMismatch.push({ orderId: order.id, ours: order.priceCny, vendor: info.priceCny });
        }
        try {
          const current = POLL_STATES.includes(order.state) ? await applyVendorStatus(ctx, order, info, counts) : order;
          if (info.isRefund && !["refunded", "lost"].includes(current.state)) flagged.set(current.id, { order: current, amountCny: info.priceCny ?? current.priceCny ?? 0 });
        } catch { counts.errors += 1; }
      }
    }
  }
  // Top-ups and refunds the balance already shows are counted before the balance is judged.
  const arrivals = await resolveArrivals(ctx, { flagged });
  counts.refunds += arrivals.refunded.length;
  counts.pendingRefunds += await notePendingRefunds(ctx, flagged, new Set(arrivals.refunded));
  // The balance against what the flows since the anchor say it should be.
  const { money, powerCount } = await ctx.market.balance();
  const { expected, flows } = await expectedBalance(ctx, anchor);
  const diff = round2(money - expected);
  /** @type {Array<{ orderId?: string, topupId?: string, amountCny: number }>} */
  let explainedDebits = [];
  /** @type {Array<{ orderId?: string, topupId?: string, amountCny: number }>} */
  let explainedCredits = [];
  if (Math.abs(diff) > MARKET_RULES.epsilonCny) {
    const open = await ctx.store.listDecisionOrders({ states: ["unknown", "reserved"] });
    const debits = open.filter((order) => order.state === "unknown" || sendInFlight(order)).map((order) => ({ orderId: order.id, amountCny: order.priceCny ?? 0 }));
    // Money that may have arrived and is not counted yet: refunds not flagged, top-ups not certain.
    const credits = arrivals.pending.map((item) => (item.kind === "topup" ? { topupId: item.id, amountCny: item.amountCny } : { orderId: item.id, amountCny: item.amountCny }));
    if (diff < 0) explainedDebits = subsetSum(debits, -diff) ?? [];
    else explainedCredits = subsetSum(credits, diff) ?? [];
  }
  const debitSum = explainedDebits.reduce((total, item) => total + item.amountCny, 0);
  const creditSum = explainedCredits.reduce((total, item) => total + item.amountCny, 0);
  const residual = round2(diff + debitSum - creditSum);
  // Every project's ledger against its orders.
  const projectBreaks = [];
  for (const project of await listAllBudgetedProjects(ctx.store, { activeOnly: false })) {
    const breaks = projectIdentityBreaks(await ctx.store.listDecisionOrders({ geoProjectId: project.id }), await ctx.store.ledgerSums({ geoProjectId: project.id }));
    for (const item of breaks) projectBreaks.push({ geoProjectId: project.id, ...item });
  }
  const balanced = Math.abs(residual) <= MARKET_RULES.epsilonCny && !projectBreaks.length;
  // A stop lasts until an operator clears it: the next run starts from the
  // observed balance and would otherwise find nothing wrong and lift it.
  const carried = latest.status === "mismatch" && !latest.details?.clearedAt;
  const status = balanced && !carried ? "ok" : "mismatch";
  const details = {
    kind: "daily",
    carriedFrom: carried ? latest.day : null,
    observedAt: now.toISOString(),
    // The next expectation starts from the balance with the open orders the
    // residual was explained by taken back out, so their flows count when they land.
    anchorBalance: balanced ? round2(money + debitSum - creditSum) : money,
    previousAnchor: anchor,
    flows,
    residual,
    explainedDebits: explainedDebits.slice(0, 50),
    explainedCredits: explainedCredits.slice(0, 50),
    orders: { checked: counts.polled, transitions: counts.transitions, missing: missing.slice(0, 50), priceMismatch: priceMismatch.slice(0, 50),
      refunds: counts.refunds, pendingRefunds: counts.pendingRefunds, errors: counts.errors },
    projectBreaks: projectBreaks.slice(0, 50),
    powerCount,
    stopNewOrders: status === "mismatch",
  };
  await ctx.store.upsertReconciliation({ day, ours: expected, vendor: money, balance: money, diff, status, details, at: now.toISOString() });
  if (!balanced) {
    await fire(ctx.alertOperator, { type: "reconciliation_mismatch", day, diff, residual, projectBreaks: projectBreaks.length, idempotencyKey: `geo:market:reconcile:${day}` });
  }
  if (missing.length) {
    await fire(ctx.alertOperator, { type: "orders_missing_at_vendor", day, orderIds: missing.slice(0, 20), idempotencyKey: `geo:market:missing:${day}` });
  }
  return { status, day, diff, residual, balance: money, expected, projectBreaks: projectBreaks.length, missing: missing.length, priceMismatch: priceMismatch.length };
}

// ------------------------------------------------------------------ top-ups

/** Spend the next days are expected to need: the last week's average plus the queue. @param {ReturnType<typeof context>} ctx */
async function projectedDailySpend(ctx) {
  const now = ctx.now();
  const flows = await ctx.store.platformFlowsSince(new Date(now.getTime() - 7 * DAY).toISOString());
  const weekly = flows.charges.reduce((total, row) => total + row.amountCny, 0) / 7;
  const queued = (await ctx.store.listDecisionOrders({ states: ["planned", "reserved"] })).reduce((total, order) => total + (order.priceCny ?? 0), 0);
  return round2(weekly + queued / MARKET_RULES.lowWaterDays);
}

/**
 * Hourly: confirm requested top-ups whose money arrived, and request one when
 * the balance is under three days of projected spend — up to fourteen days,
 * never above the operator's cap. No cap configured, no request.
 * @param {MarketDeps} deps
 */
export async function tickTopups(deps) {
  const ctx = context(deps);
  if (!ctx.configured) return { skipped: "market_unconfigured" };
  const counts = { confirmed: 0, requested: 0, open: 0, balance: /** @type {number | null} */ (null), projectedDailyCny: 0, note: /** @type {string | null} */ (null) };
  // A top-up is confirmed only when the balance cannot be explained without
  // it — a refund that landed meanwhile is not taken for the operator's money.
  const arrivals = await resolveArrivals(ctx, { confirmRefunds: false });
  const money = arrivals.balance;
  counts.balance = money;
  counts.confirmed = arrivals.topupsConfirmed.length;
  counts.open = arrivals.pending.filter((item) => item.kind === "topup").length;
  const cap = ctx.config.mediaMarketBalanceCapCny == null ? null : Number(ctx.config.mediaMarketBalanceCapCny);
  if (cap == null || !Number.isFinite(cap)) { counts.note = "balance_cap_unset"; return counts; }
  if (counts.open) return counts;
  const daily = await projectedDailySpend(ctx);
  counts.projectedDailyCny = daily;
  if (daily <= 0 || money >= MARKET_RULES.lowWaterDays * daily) return counts;
  const amount = Math.ceil(Math.min(MARKET_RULES.targetWaterDays * daily - money, cap - money));
  if (amount <= 0) { counts.note = "balance_at_cap"; return counts; }
  const topup = await ctx.store.insertTopup({ amountCny: amount, balanceBefore: money, at: ctx.now().toISOString(),
    note: `projected ${daily}/day; balance ${money}; cap ${cap}` });
  counts.requested += 1;
  await fire(ctx.alertOperator, { type: "topup_requested", topupId: topup.id, amountCny: amount, balance: money, idempotencyKey: `geo:market:topup:${topup.id}` });
  return counts;
}

// ------------------------------------------------------------- route hooks

/** @param {unknown} value */
function parseMoney(value) {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(number) ? round2(number) : NaN;
}

/**
 * Set a project's distribution budget: the one human stop on spending. A zero
 * total stops new orders (no plan, no reserve, no send: `budgetStopped`); what is
 * already placed runs its course.
 * @param {MarketDeps} deps @param {{ userId: string, geoProjectId: string, totalCny: unknown, dailyCny: unknown }} input
 */
export async function setBudget(deps, { userId, geoProjectId, totalCny, dailyCny }) {
  const ctx = context(deps);
  const total = parseMoney(totalCny);
  const daily = parseMoney(dailyCny);
  if (!(total >= 0 && total <= 10_000_000) || !(daily >= 0 && daily <= 10_000_000) || (total > 0 && daily > total) || (total > 0 && daily === 0)) {
    throw marketFailure("400", "geo_budget_invalid", "The budget needs a total and a daily cap from 0 to 10,000,000, the daily cap not above the total.");
  }
  const at = ctx.now().toISOString();
  const budget = { totalCny: total, dailyCny: daily, setAt: at };
  const project = await ctx.store.setProjectBudget({ geoProjectId, userId, budget, at,
    ledgerRow: { amountCny: total, note: JSON.stringify({ dailyCny: daily }) } });
  if (!project) throw marketFailure("404", "geo_project_not_found", "No such GEO project.");
  return { budget: { totalCny: total, dailyCny: daily } };
}

/**
 * 撤单: only before the outlet accepted. A planned order is simply dropped; a
 * sent one is withdrawn at the vendor, and its reserve stays held until the
 * refund shows in the balance.
 * @param {MarketDeps} deps @param {{ userId: string, geoProjectId: string, orderId: string }} input
 */
export async function cancelOrder(deps, { userId, geoProjectId, orderId }) {
  const ctx = context(deps);
  const order = await ctx.store.getOrder(orderId);
  if (!order || order.userId !== userId || order.geoProjectId !== geoProjectId) throw marketFailure("404", "geo_order_not_found", "No such order.");
  if (order.state === "planned") {
    const moved = await transition(ctx, order, "cancelled", { detail: { reason: "user_cancelled" } });
    if (!moved) throw marketFailure("409", "geo_order_not_cancellable", "The order moved on while it was being cancelled.");
    return { id: moved.id, state: moved.state };
  }
  if (order.state === "reserved") {
    if (sendInFlight(order)) throw marketFailure("409", "geo_order_in_flight", "The order is being sent; it can be cancelled once the outlet has it.");
    const moved = await transition(ctx, order, "cancelled", { detail: { reason: "user_cancelled" }, ledger: [{ kind: "release", amountCny: order.reserveCny ?? 0 }] });
    if (!moved) throw marketFailure("409", "geo_order_not_cancellable", "The order moved on while it was being cancelled.");
    return { id: moved.id, state: moved.state };
  }
  if (order.state !== "submitted") throw marketFailure("409", "geo_order_not_cancellable", "The outlet has already taken this order.");
  if (!ctx.configured) throw marketFailure("503", "media_market_unconfigured", "The media marketplace is not configured.");
  try {
    await ctx.market.cancelOrder(order.mediaType, order.vendorOrderNid);
  } catch (error) {
    if (/** @type {any} */ (error)?.code === "media_market_refused") throw marketFailure("409", "geo_order_not_cancellable", "The outlet has already taken this order.");
    throw error;
  }
  const moved = await transition(ctx, order, "cancelled", { detail: { reason: "user_cancelled" } });
  return { id: order.id, state: moved?.state ?? (await ctx.store.getOrder(order.id))?.state ?? order.state };
}

/**
 * Operator: an after-sale that will not be recovered (appeal refused, window
 * missed, a price above the reserve accepted). Money the vendor kept is spent
 * at its full price — above the reserve too, which is exactly the case that
 * stopped at `problem` — and what is left of the reserve released, in the
 * same write.
 * @param {MarketDeps} deps @param {{ orderId: string, operatorId: string, reason: string }} input
 */
export async function markOrderLost(deps, { orderId, operatorId, reason }) {
  const ctx = context(deps);
  const order = await ctx.store.getOrder(orderId);
  if (!order || !["problem", "rejected", "cancelled"].includes(order.state) || !order.vendorOrderNid) {
    throw marketFailure("404", "geo_order_not_found", "No order by that id may be written off.");
  }
  const detail = { reason: String(reason ?? "").slice(0, 300) || "written_off", resolvedBy: operatorId };
  if (order.settledCny != null) {
    const moved = await transition(ctx, order, "lost", { detail });
    return { id: order.id, state: moved?.state ?? order.state };
  }
  const reserve = order.reserveCny ?? 0;
  const spent = round2(order.priceCny ?? reserve);
  const moved = await transition(ctx, order, "lost", {
    detail, patch: { settledCny: spent },
    ledger: [{ kind: "settle", amountCny: spent, note: "written off" }, ...(reserve - spent > 0 ? [{ kind: "release", amountCny: round2(reserve - spent) }] : [])],
  });
  return { id: order.id, state: moved?.state ?? order.state };
}

/**
 * Operator: settle an `unknown` order either way — the vendor has it (its
 * order number, checked against the vendor), or it was never created.
 * @param {MarketDeps} deps @param {{ orderId: string, operatorId: string, created: boolean, vendorOrderNid?: string }} input
 */
export async function resolveUnknownOrder(deps, { orderId, operatorId, created, vendorOrderNid }) {
  const ctx = context(deps);
  const order = await ctx.store.getOrder(orderId);
  if (!order || order.state !== "unknown") throw marketFailure("404", "geo_order_not_found", "No unknown order by that id.");
  if (created) {
    if (!ctx.configured) throw marketFailure("503", "media_market_unconfigured", "The media marketplace is not configured.");
    const nid = String(vendorOrderNid ?? "");
    const [info] = await ctx.market.orderInfo(order.mediaType, [nid]);
    if (!info || (info.resourceId && info.resourceId !== order.resourceId)) {
      throw marketFailure("409", "geo_order_not_found_at_vendor", "The vendor does not have that order for this outlet.");
    }
    const moved = await transition(ctx, order, "submitted", { patch: { vendorOrderNid: nid }, detail: { resolvedBy: operatorId, vendorOrderNid: nid } });
    return { id: order.id, state: moved?.state ?? order.state };
  }
  const moved = await transition(ctx, order, "cancelled", {
    detail: { resolvedBy: operatorId, reason: "not_created" }, ledger: [{ kind: "release", amountCny: order.reserveCny ?? 0, note: "never created" }],
  });
  return { id: order.id, state: moved?.state ?? order.state };
}

/**
 * Operator: the balance shows the top-up paid (or not yet — then the
 * operator's word is noted and the hourly tick confirms it when it lands).
 * @param {MarketDeps} deps @param {{ topupId: string, operatorId: string, amountCny?: number }} input
 */
export async function confirmTopup(deps, { topupId, operatorId, amountCny }) {
  const ctx = context(deps);
  const topup = await ctx.store.getTopup(topupId);
  if (!topup) throw marketFailure("404", "geo_topup_not_found", "No such top-up request.");
  if (topup.status !== "requested") throw marketFailure("409", "geo_topup_not_pending", "This top-up is no longer waiting.");
  if (!ctx.configured) throw marketFailure("503", "media_market_unconfigured", "The media marketplace is not configured.");
  const amount = amountCny == null ? topup.amountCny ?? 0 : parseMoney(amountCny);
  if (!(amount > 0)) throw marketFailure("400", "geo_topup_invalid", "The paid amount must be above zero.");
  const at = ctx.now().toISOString();
  // The operator's paid amount is what the balance is checked for — and kept,
  // so the hourly tick checks the same amount if it has not landed yet.
  const arrivals = await resolveArrivals(ctx, { confirmRefunds: false, amounts: new Map([[topup.id, amount]]) });
  const note = `${topup.note ?? ""} · ${operatorId} marked paid ${amount} at ${at}`.trim();
  if (arrivals.topupsConfirmed.includes(topup.id)) {
    await ctx.store.noteTopup(topup.id, note);
    return { id: topup.id, status: "confirmed", balance: arrivals.balance };
  }
  await ctx.store.updateTopup(topup.id, { from: "requested", to: "requested", at, amountCny: amount, note });
  return { id: topup.id, status: "awaiting_balance", balance: arrivals.balance };
}

/**
 * Operator: clear a reconciliation stop after looking at it.
 * @param {MarketDeps} deps @param {{ operatorId: string, note?: string }} input
 */
export async function clearStop(deps, { operatorId, note }) {
  const ctx = context(deps);
  const latest = await ctx.store.latestReconciliation();
  if (!latest || latest.status !== "mismatch") return { cleared: false };
  await ctx.store.patchReconciliationDetails(latest.day, { clearedAt: ctx.now().toISOString(), clearedBy: operatorId, clearNote: String(note ?? "").slice(0, 500) });
  return { cleared: true, day: latest.day };
}

/**
 * Operator: the market as a whole (GET /api/geo/market).
 * @param {MarketDeps} deps
 */
export async function marketStatus(deps) {
  const ctx = context(deps);
  /** @type {{ money: number, powerCount: number | null } | null} */
  let balance = null;
  /** @type {string | null} */
  let balanceError = null;
  if (ctx.configured) {
    try { balance = await ctx.market.balance(); } catch (error) { balanceError = /** @type {any} */ (error)?.code ?? "failed"; }
  }
  const stop = await stopState(ctx);
  const cap = ctx.config.mediaMarketBalanceCapCny ?? null;
  const unknown = await ctx.store.listOrders({ states: ["unknown"], limit: 100 });
  const problems = await ctx.store.listOrders({ states: ["problem"], limit: 100 });
  const notes = [];
  if (!ctx.configured) notes.push("market_unconfigured");
  if (cap == null) notes.push("balance_cap_unset");
  if (stop.stopped) notes.push("orders_stopped");
  return {
    configured: ctx.configured,
    balance,
    balanceError,
    balanceCapCny: cap,
    stopNewOrders: stop,
    lastReconciliation: await ctx.store.latestReconciliation(),
    topups: await ctx.store.listTopups({ limit: 10 }),
    unknownOrders: unknown.map((order) => ({ id: order.id, geoProjectId: order.geoProjectId, mediaType: order.mediaType, resourceId: order.resourceId,
      priceCny: order.priceCny, reserveCny: order.reserveCny, sentAt: order.sentAt })),
    problemOrders: problems.length,
    notes,
    client: ctx.market?.status?.() ?? null,
  };
}

/**
 * The readiness line for the `geo` check: what the market can and cannot do.
 * @param {Record<string, any>} config @param {{ configured?: boolean } | null} market
 */
export function geoMarketReadiness(config, market) {
  // One definition of "configured" (mediaMarketConfigured): a URL and a usable key file.
  const configured = market ? market.configured === true : mediaMarketConfigured(config);
  const notes = [];
  if (!configured) notes.push("media_market_unconfigured");
  if (config?.mediaMarketBalanceCapCny == null) notes.push("balance_cap_unset_no_topup_requests");
  return { configured, notes };
}

/**
 * The monitoring package reports an article URL cited by an engine. Counted
 * once per order and engine; the answer says whether this was the first time
 * (for 「第一次被 AI 引用」).
 * @param {MarketDeps} deps @param {{ orderId?: string, url?: string, engine: string }} input
 */
export async function noteCitation(deps, { orderId, url, engine }) {
  const ctx = context(deps);
  if (!/^[a-z]{2,20}$/.test(String(engine ?? ""))) throw marketFailure("400", "geo_engine_invalid", "Unknown engine.");
  let order = orderId ? await ctx.store.getOrder(orderId) : null;
  if (!order && url) {
    const candidates = [String(url), String(url).replace(/#.*$/, ""), String(url).replace(/#.*$/, "").replace(/\/$/, "")];
    for (const candidate of [...new Set(candidates)]) {
      [order] = await ctx.store.listOrders({ publishedUrl: candidate, limit: 1 });
      if (order) break;
    }
  }
  if (!order) return { matched: false };
  const events = await ctx.store.listOrderEvents(order.id, 500);
  const cited = events.filter((event) => event.detail?.phase === "cited");
  if (cited.some((event) => event.detail?.engine === engine)) return { matched: true, first: false, orderId: order.id, articleId: order.articleId };
  await ctx.store.annotateOrder(order.id, { at: ctx.now().toISOString(), detail: { phase: "cited", engine } });
  await ctx.store.incrementMediaOutcome({ mediaType: order.mediaType, resourceId: order.resourceId, engine, cited: 1, at: ctx.now().toISOString() });
  return { matched: true, first: true, firstForOrder: cited.length === 0, orderId: order.id, articleId: order.articleId };
}
