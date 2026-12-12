import { createHash } from "node:crypto";
import { FRONTIER_AGENCY_REGIONS, frontierAgencyByKey, frontierDayIn, frontierDaysBetween, frontierSourceDisplayName } from "@evimed/domain";
import { guidelinesForProduct } from "./evidenceZoneGuidelines.mjs";
import { regulatoryForProduct } from "./evidenceZoneRegulatory.mjs";
import { reimbursementForProduct } from "./evidenceZoneReimbursement.mjs";
import { frontierTrackFactsView } from "./frontierTrackFacts.mjs";
import { tagKey } from "./frontierTags.mjs";

/** National regulator material can enter the dossier as a feed record only from an official original. */
export const NMPA_APPROVAL_URL = /^https?:\/\/(?:[a-z0-9-]+\.)*nmpa\.gov\.cn(?:\/|$)/i;

/**
 * @typedef {{ key: string, label: string, spellings: string[] }} ProductIdentity
 * @typedef {{ id: string, title: string, source: string, url: string | null, region: string | null, agency: string | null,
 *   date: string | null, dateKind: "event" | "published" | "effective" | null, detail: string | null, quote: string | null,
 *   kind: "research" | "regulatory" | "guideline" | "reimbursement", articleId?: string | null,
 *   recommendationScope?: "product" | "indication" }} ProductFact
 * @typedef {{ id: string, product: string, indication: string, research: ProductFact[], approvals: ProductFact[],
 *   guidelines: ProductFact[], reimbursement: ProductFact[] }} ProductProfile
 * @typedef {{ product: string, indication: string, productTerms: string[], indicationTerms: string[] }} ProductSourceQuery
 * @typedef {Pick<import("./frontierTags.mjs").FrontierTagVocabulary, "byName" | "candidatesFor">} Vocabulary
 */

/** @param {unknown} value */
function text(value) {
  return typeof value === "string" ? value.normalize("NFKC").trim().replace(/\s+/gu, " ").slice(0, 500) : "";
}

/** @param {unknown} value */
function sourceUrl(value) {
  try {
    const url = new URL(typeof value === "string" ? value : "");
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

/**
 * A generic drug's exact bilingual names can share an identity. A brand, formulation or qualified
 * indication keeps the source's wording, even when the general-purpose tag tree has a broader alias.
 * @param {unknown} value @param {"drug" | "disease"} kind @param {Vocabulary | null} vocabulary
 * @returns {ProductIdentity | null}
 */
function identity(value, kind, vocabulary) {
  const label = text(value);
  if (!label) return null;
  const tag = vocabulary?.byName(label);
  if (tag?.state === "active" && ((kind === "drug" && tag.kind === "drug-class") || (kind === "disease" && tag.kind !== "disease"))) return null;
  const genericNames = [tag?.name, tag?.nameEn].filter((name) => Boolean(name)).map(String);
  if (tag?.state === "active" && tag.kind === kind && genericNames.some((name) => tagKey(label) === tagKey(name))) {
    return { key: `tag:${tag.slug}`, label: tag.name, spellings: [...new Set([label, ...genericNames])] };
  }
  return { key: `name:${label.toLowerCase()}`, label, spellings: [label] };
}

/** @param {unknown} values @param {"drug" | "disease"} kind @param {Vocabulary | null} vocabulary */
function singleIdentity(values, kind, vocabulary) {
  if (!Array.isArray(values)) return null;
  const names = values.filter((value) => typeof value === "string" && value.trim());
  if (!names.length) return null;
  const found = names.map((name) => identity(name, kind, vocabulary));
  const first = found[0];
  if (!first || !found.every((entry) => entry?.key === first.key)) return null;
  return { ...first, spellings: [...new Set(found.flatMap((entry) => entry?.spellings ?? []))] };
}

/** @param {string} source @param {ProductIdentity} item */
function namesIn(source, item) {
  const normalized = text(source).toLowerCase();
  return item.spellings.some((spelling) => {
    const name = text(spelling).toLowerCase();
    if (/[\p{Script=Han}]/u.test(name)) return tagKey(normalized).includes(tagKey(name));
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, "u").test(normalized);
  });
}

/** @param {string} title @param {ProductIdentity} indication @param {Vocabulary | null} vocabulary */
function namesDisease(title, indication, vocabulary) {
  if (!namesIn(title, indication)) return false;
  const known = vocabulary?.byName(indication.label);
  // A short name in a narrower condition is not a second research association.
  // This also prevents a generic disease from standing for a title's specific subtype.
  return !vocabulary?.candidatesFor({ title }).some((candidate) => candidate.kind === "disease" && candidate.id !== known?.id &&
    ((known && candidate.broaderId === known.id) || [candidate.name, candidate.nameEn].some((name) => {
      const nameKey = tagKey(name);
      return indication.spellings.some((spelling) => nameKey.length > tagKey(spelling).length && nameKey.includes(tagKey(spelling)));
    })));
}

/**
 * The facts this article can put in a named profile. The zone's own title and keywords cannot
 * supply either half of that identity. The regulatory extraction identifies the reported subject,
 * while the actual source title and quote describe the action, including opinions and refusals.
 * @param {Record<string, any>} row @param {Vocabulary | null} vocabulary
 * @returns {{ product: ProductIdentity, indication: ProductIdentity, key: "research" | "approvals" | "guidelines",
 *   detail: string | null, quote: string | null, region: string | null, agency: string | null, eventDate: string | null } | null}
 */
function attributedFact(row, vocabulary) {
  if (row.role === "approval") {
    const facts = frontierTrackFactsView(row.track_facts, "approval");
    if (facts?.kind !== "approval" || !facts.drug.quote || !facts.indication?.quote) return null;
    const product = identity(facts.drug.text, "drug", vocabulary);
    const indication = identity(facts.indication.text, "disease", vocabulary);
    if (!product || !indication) return null;
    const agency = frontierAgencyByKey(facts.agency?.key);
    const region = agency?.region === "other" ? null : FRONTIER_AGENCY_REGIONS.find((entry) => entry.key === agency?.region)?.label ?? null;
    return { product, indication, key: "approvals", detail: facts.indication.text, quote: facts.indication.quote,
      region, agency: agency?.name ?? null, eventDate: facts.date };
  }
  const product = singleIdentity(row.entities?.drugs, "drug", vocabulary);
  if (!product) return null;
  if (row.role === "guideline") {
    const facts = frontierTrackFactsView(row.track_facts, "guideline");
    if (facts?.kind !== "guideline" || !facts.scope?.quote) return null;
    const indication = identity(facts.scope.text, "disease", vocabulary);
    if (!indication) return null;
    const recommendation = facts.recommendations.find((entry) => entry.quote && namesIn(entry.quote, product)
      && namesDisease(entry.quote, indication, vocabulary));
    if (!recommendation) return null;
    return { product, indication, key: "guidelines", detail: recommendation.text,
      quote: recommendation.quote, region: null, agency: null, eventDate: null };
  }
  if (row.role !== "research") return null;
  const indication = singleIdentity(row.entities?.diseases, "disease", vocabulary);
  if (!indication || ![row.title_zh, row.title_raw].some((title) => typeof title === "string"
    && namesIn(title, product) && namesDisease(title, indication, vocabulary))) return null;
  return { product, indication, key: "research", detail: null, quote: null, region: null, agency: null, eventDate: null };
}

/** @param {ProductIdentity} product @param {ProductIdentity} indication */
function profileId(product, indication) {
  return createHash("sha256").update(JSON.stringify([product.key, indication.key])).digest("hex").slice(0, 24);
}

/** @param {ProductIdentity} product @param {ProductIdentity} indication @returns {ProductProfile} */
function emptyProfile(product, indication) {
  return { id: profileId(product, indication), product: product.label, indication: indication.label,
    research: [], approvals: [], guidelines: [], reimbursement: [] };
}

/** @param {{product: string, indication: string}} selection @param {Vocabulary | null} vocabulary */
export function selectedEvidenceZoneProduct(selection, vocabulary) {
  const product = identity(selection.product, "drug", vocabulary);
  const indication = identity(selection.indication, "disease", vocabulary);
  if (!product || !indication) return null;
  // A glossary candidate with an exact bilingual name can help search public sources.
  // It does not merge profiles, promote a tag, or broaden a qualified indication.
  const spellings = (/** @type {string} */ label, /** @type {"drug" | "disease"} */ kind) => {
    const tag = vocabulary?.byName(label);
    const exact = tag?.kind === kind && (tag.state === "active" || tag.state === "candidate")
      && [tag.name, tag.nameEn].some(name => name && tagKey(name) === tagKey(label));
    return [label, ...(exact ? [tag.name, tag.nameEn] : [])].filter(Boolean).map(String);
  };
  const namedParts = [...product.label.matchAll(/\(([^()]+)\)/gu)].map((match) => match[1]);
  const parts = namedParts.length ? [product.label.replace(/\([^()]+\)/gu, " ").trim(), ...namedParts] : [];
  const productTerms = [...new Set([...product.spellings, ...[product.label, ...parts].flatMap(part => spellings(part, "drug"))])].slice(0, 8);
  const indicationTerms = [...new Set([...indication.spellings, ...spellings(indication.label, "disease")])];
  return { profile: emptyProfile(product, indication), sourceQuery: {
    product: product.label, indication: indication.label, productTerms, indicationTerms,
  } };
}

/** @param {Record<string, any>} row @param {NonNullable<ReturnType<typeof attributedFact>>} fact @param {string} title @param {string} timeZone
 * @returns {ProductFact} */
function articleFact(row, fact, title, timeZone) {
  const { key, detail, quote, region, agency, eventDate } = fact;
  const publishedDay = row.published_at && row.date_precision !== "inferred" && Number.isFinite(new Date(row.published_at).getTime())
    ? frontierDayIn(row.published_at, timeZone) : null;
  const id = String(row.public_id);
  return {
    id, articleId: id, title,
    source: frontierSourceDisplayName({ id: row.primary_source_id, name: row.source_name, ownerEntity: row.source_owner, access: row.source_access, journal: row.item_journal }),
    date: eventDate ?? publishedDay, dateKind: eventDate ? "event" : publishedDay ? "published" : null,
    url: sourceUrl(row.canonical_url), detail, quote, region, agency,
    kind: key === "approvals" ? "regulatory" : key === "guidelines" ? "guideline" : "research",
    ...(key === "guidelines" ? { recommendationScope: "product" } : {}),
  };
}

/** @param {Record<string, any>} row @param {NonNullable<ReturnType<typeof attributedFact>>} fact */
function inDossierScope(row, fact) {
  return fact.key !== "approvals" || (row.track_facts?.agency?.key === "nmpa"
    && NMPA_APPROVAL_URL.test(sourceUrl(row.canonical_url) ?? ""));
}

/**
 * Project a bounded set of authorized articles into source-linked observations for named
 * product–indication pairs. Empty sections do not express a market or treatment status.
 * @param {Array<Record<string, any>>} rows @param {{ vocabulary: Vocabulary | null, timeZone: string, truncated: boolean }} options
 */
export function projectEvidenceZoneProducts(rows, { vocabulary, timeZone, truncated }) {
  /** @type {Map<string, ProductProfile>} */
  const profiles = new Map();
  let unassigned = 0;
  for (const row of rows) {
    const title = text(row.title_zh) || text(row.title_raw);
    const fact = attributedFact(row, vocabulary);
    if (!fact || !title) { unassigned += 1; continue; }
    const { product, indication, key } = fact;
    const id = profileId(product, indication);
    let profile = profiles.get(id);
    if (!profile) {
      profile = emptyProfile(product, indication);
      profiles.set(id, profile);
    }
    if (inDossierScope(row, fact)) profile[key].push(articleFact(row, fact, title, timeZone));
  }
  return { profiles: [...profiles.values()], coverage: { itemsReviewed: rows.length, unassigned, truncated } };
}

/**
 * Fallback projection used only when strict single-entity extraction yields zero profiles:
 * allows head-to-head / multi-drug research articles to contribute profiles for each concrete
 * (non-class) drug and disease explicitly named in the article's own title.
 * @param {Array<Record<string, any>>} rows @param {{ vocabulary: Vocabulary | null, timeZone: string, truncated: boolean }} options
 */
export function projectFallbackZoneProducts(rows, { vocabulary, timeZone, truncated }) {
  /** @type {Map<string, ProductProfile>} */
  const profiles = new Map();
  let unassigned = 0;
  for (const row of rows) {
    const title = text(row.title_zh) || text(row.title_raw);
    if (!title || row.role !== "research") { unassigned += 1; continue; }
    const titles = [row.title_zh, row.title_raw].filter((value) => typeof value === "string" && value.trim());
    const drugs = (Array.isArray(row.entities?.drugs) ? row.entities.drugs : [])
      .map((name) => identity(name, "drug", vocabulary))
      .filter((item) => Boolean(item) && titles.some((t) => namesIn(t, item)));
    const diseases = (Array.isArray(row.entities?.diseases) ? row.entities.diseases : [])
      .map((name) => identity(name, "disease", vocabulary))
      .filter((item) => Boolean(item) && titles.some((t) => namesDisease(t, item, vocabulary)));
    if (!drugs.length || !diseases.length) { unassigned += 1; continue; }
    const seenPairs = new Set();
    for (const product of drugs) {
      for (const indication of diseases) {
        const id = profileId(product, indication);
        if (seenPairs.has(id)) continue;
        seenPairs.add(id);
        let profile = profiles.get(id);
        if (!profile) {
          profile = emptyProfile(product, indication);
          profiles.set(id, profile);
        }
        profile.research.push(articleFact(row, {
          product, indication, key: "research", detail: null, quote: null, region: null, agency: null, eventDate: null,
        }, title, timeZone));
      }
    }
  }
  const ranked = [...profiles.values()].sort((a, b) => b.research.length - a.research.length || a.product.localeCompare(b.product, "zh"));
  return { profiles: ranked.slice(0, 12), coverage: { itemsReviewed: rows.length, unassigned, truncated } };
}

/** @param {ProductProfile[]} profiles @param {Vocabulary | null} vocabulary */
export function evidenceZoneProductLookup(profiles, vocabulary) {
  const spellings = (/** @type {"drug" | "disease"} */ kind, /** @type {string} */ label) =>
    (identity(label, kind, vocabulary)?.spellings ?? [label]).map(tagKey);
  return {
    products: [...new Set(profiles.flatMap((profile) => spellings("drug", profile.product)))],
    indications: [...new Set(profiles.flatMap((profile) => spellings("disease", profile.indication)))],
  };
}

/** @param {ProductFact[]} facts */
export function uniqueProductFacts(facts) {
  const seenIds = new Set();
  const seenSources = new Set();
  const primary = facts.filter((fact) => fact.articleId === null && fact.url && fact.date);
  return facts.filter((fact) => {
    // One source can document several separately dated decisions or effective versions.
    const source = fact.url && JSON.stringify([fact.url, fact.date, fact.dateKind]);
    // A feed report can carry the same headline a few days before or after the linked official copy.
    if (fact.articleId && fact.date && primary.some((entry) => tagKey(entry.title) === tagKey(fact.title)
      && Math.abs(frontierDaysBetween(entry.date ?? "", fact.date ?? "")) <= 7)) return false;
    if (seenIds.has(fact.id) || (source && seenSources.has(source))) return false;
    seenIds.add(fact.id);
    if (source) seenSources.add(source);
    return true;
  });
}

/**
 * Add exact matches from the public evidence corpus and identifiable primary sources to existing profiles.
 * Supplemental records cannot create a profile or replace the zone's identity.
 * @param {ProductProfile[]} profiles @param {Array<Record<string, any>>} rows
 * @param {{ vocabulary: Vocabulary | null, timeZone: string, now: Date }} options
 */
export function completeEvidenceZoneProducts(profiles, rows, { vocabulary, timeZone, now }) {
  const byId = new Map(profiles.map((profile) => [profile.id, profile]));
  for (const row of rows) {
    const fact = attributedFact(row, vocabulary);
    const title = text(row.title_zh) || text(row.title_raw);
    if (!fact || fact.key === "research" || !title || !inDossierScope(row, fact)) continue;
    const profile = byId.get(profileId(fact.product, fact.indication));
    profile?.[fact.key].push(articleFact(row, fact, title, timeZone));
  }
  return profiles.map((profile) => ({
    ...profile,
    approvals: uniqueProductFacts([...regulatoryForProduct(profile).filter(fact => fact.region === "国内")
      .map(fact => ({ ...fact, articleId: null })), ...profile.approvals]),
    guidelines: uniqueProductFacts([...guidelinesForProduct(profile).map((fact) => ({ ...fact, articleId: null })), ...profile.guidelines]),
    reimbursement: reimbursementForProduct(profile, now).map((fact) => ({ ...fact, articleId: null })),
  }));
}

/**
 * Fallback regulatory approval recall used in reads.products() only for profiles whose strict NMPA-only
 * extraction returned zero approvals: surfaces real NMPA / CDE / FDA / EMA approval articles already
 * collected in the zone, preserving each record's true agency, region, date, and source URL.
 * @param {ProductProfile[]} profiles @param {Array<Record<string, any>>} rows
 * @param {{ vocabulary: Vocabulary | null, timeZone: string }} options
 */
export function supplementFallbackApprovals(profiles, rows, { vocabulary, timeZone }) {
  const approvalRows = rows.filter((row) => row.role === "approval");
  if (!approvalRows.length) return profiles;
  return profiles.map((profile) => {
    if (profile.approvals.length > 0) return profile;
    const productId = identity(profile.product, "drug", vocabulary) ?? { key: `name:${profile.product.toLowerCase()}`, label: profile.product, spellings: [profile.product] };
    const matched = [];
    for (const row of approvalRows) {
      const title = text(row.title_zh) || text(row.title_raw);
      if (!title) continue;
      const titles = [row.title_zh, row.title_raw].filter((v) => typeof v === "string" && v.trim());
      const drugs = Array.isArray(row.entities?.drugs) ? row.entities.drugs.filter((v) => typeof v === "string") : [];
      const trackDrug = text(row.track_facts?.drug?.text);
      const hitsProduct = titles.some((t) => namesIn(t, productId))
        || drugs.some((d) => namesIn(d, productId))
        || (trackDrug && namesIn(trackDrug, productId));
      if (!hitsProduct) continue;
      const facts = frontierTrackFactsView(row.track_facts, "approval");
      const agencyKey = facts?.agency?.key ?? (/FDA/i.test(title) ? "fda" : /EMA|CHMP/i.test(title) ? "ema" : /NMPA|国家药监局|药审中心|CDE/i.test(title) ? "nmpa" : null);
      const agency = agencyKey ? frontierAgencyByKey(agencyKey) : null;
      const region = agency?.region === "other" ? null : FRONTIER_AGENCY_REGIONS.find((entry) => entry.key === agency?.region)?.label ?? (agencyKey === "nmpa" ? "国内" : agencyKey ? "海外" : null);
      matched.push(articleFact(row, {
        product: productId,
        indication: { key: `name:${profile.indication.toLowerCase()}`, label: profile.indication, spellings: [profile.indication] },
        key: "approvals",
        detail: facts?.indication?.text ?? null,
        quote: facts?.indication?.quote ?? null,
        region,
        agency: agency?.name ?? (agencyKey === "fda" ? "FDA" : agencyKey === "ema" ? "EMA" : null),
        eventDate: facts?.date ?? null,
      }, title, timeZone));
    }
    return matched.length ? { ...profile, approvals: uniqueProductFacts(matched).slice(0, 8) } : profile;
  });
}
