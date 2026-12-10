import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { frontierDayIn } from "@evimed/domain";

/**
 * @typedef {"basic" | "commercial"} CoverageType
 * @typedef {[section: string, number: string, name: string, page: number, coverage?: string,
 *   form?: string, scope?: string, code?: string, classification?: string, brand?: string,
 *   agreementFrom?: string, agreementThrough?: string, payment?: string]} CatalogRow
 * @typedef {{ year: number, type: CoverageType, publishedOn: string, effectiveOn: string, url: string,
 *   noticeUrl: string, sha256: string, pageCount: number, entries: CatalogRow[] }} Catalog
 * @typedef {{ product: string, indication?: string, productTerms?: readonly string[], indicationTerms?: readonly string[] }} ProductQuery
 */

const agency = "国家医疗保障局";
/** @type {Record<string, string>} */
const sectionNames = {
  western: "西药部分",
  traditional: "中成药部分",
  "negotiated-western": "协议期内谈判药品 · 西药",
  "negotiated-traditional": "协议期内谈判药品 · 中成药",
  "bid-western": "竞价药品 · 西药",
  "bid-traditional": "竞价药品 · 中成药",
  herbal: "中药饮片部分",
  "cold-otc": "凡例列明的复方感冒 OTC 制剂",
  commercial: "商保创新药品",
};
const exactNames = [
  ["达格列净", "达格列净片", "Dapagliflozin", "安达唐", "Forxiga", "Farxiga"],
  ["德曲妥珠单抗", "注射用德曲妥珠单抗", "Trastuzumab deruxtecan", "Enhertu", "优赫得", "T-DXd"],
  ["阿美替尼", "甲磺酸阿美替尼片", "Aumolertinib", "Aumseqa(阿美替尼)"],
  ["司美格鲁肽", "司美格鲁肽注射液", "Semaglutide"],
  ["替尔泊肽", "替尔泊肽注射液", "Tirzepatide"],
  ["瑞基奥仑赛", "瑞基奥仑赛注射液", "瑞基奥仑赛注射液(倍诺达)", "倍诺达", "Relmacabtagene autoleucel"],
];

/** @param {string} value */
function key(value) {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/gu, "");
}

const synonyms = new Map(exactNames.flatMap((names) => {
  const keys = names.map(key);
  return keys.map((name) => [name, keys]);
}));

const dosageSuffix = /(?:注射用浓溶液|注射用溶液|溶液剂|无菌粉末|口服混悬液|口服溶液|口服液|喷雾剂|注射液|混悬剂|注射剂|肠溶胶囊|缓释胶囊|软胶囊|胶囊|口腔崩解片|肠溶片|控释片|缓释片|分散片|咀嚼片|颗粒剂|颗粒|滴眼液|滴耳液|滴剂|片剂|片|凝胶|栓剂|乳膏)$/u;

/** @param {string} name */
function genericName(name) {
  const original = name.replace(/\n/gu, "");
  const ingredient = original.replace(/^注射用/u, "").replace(dosageSuffix, "");
  return ingredient.length >= 2 && ingredient !== original ? ingredient : null;
}

/** @param {CatalogRow} row */
function rowNames(row) {
  const [section, , name, , , form, , , , brand] = row;
  const names = [name, form && name + form, brand];
  const lines = name.split("\n");
  // Printed cells occasionally contain more than one named formulation. Keep the
  // original cell and index separate lines only when every line has a formulation.
  if (lines.length > 1 && lines.every((line) =>
    line.length > 4 && /(?:液|丸|片|散|膏|颗粒|胶囊|剂)(?:[（(].*[)）])?$/u.test(line))) {
    names.push(...lines);
  }
  // A named dosage form can add its literal ingredient name, preserving salts and
  // every combination ingredient. Traditional products and herbal slices keep their names.
  if (section.includes("western") || section === "commercial") {
    names.push(genericName(name) ?? undefined);
  }
  return names.filter((candidate) => typeof candidate === "string" && candidate.length > 0).map((candidate) => key(/** @type {string} */ (candidate)));
}

/** @type {Array<{catalog: Catalog, byName: Map<string, CatalogRow[]>}> | null | undefined} */
let indexedCatalogs;

function catalogIndex() {
  if (indexedCatalogs !== undefined) return indexedCatalogs;
  try {
    const bundle = /** @type {{catalogs: Catalog[]}} */ (
      JSON.parse(readFileSync(new URL("./evidenceZoneReimbursementCatalog.json", import.meta.url), "utf8"))
    );
    indexedCatalogs = bundle.catalogs.map((catalog) => {
      /** @type {Map<string, CatalogRow[]>} */
      const byName = new Map();
      for (const row of catalog.entries) {
        for (const name of new Set(rowNames(row))) {
          const group = byName.get(name) ?? [];
          group.push(row);
          byName.set(name, group);
        }
      }
      return { catalog, byName };
    });
  } catch {
    indexedCatalogs = null;
  }
  return indexedCatalogs;
}

/** @param {Catalog} catalog @param {CatalogRow} row @param {string} day */
function buildFact(catalog, row, day) {
  const [section, number, printedName, page, coverage, form, scope, code, classification, brand,
    agreementFrom, agreementThrough, payment] = row;
  const name = printedName.replace(/\n/gu, "");
  const basic = catalog.type === "basic";
  const effectiveFrom = agreementFrom && agreementFrom > catalog.effectiveOn ? agreementFrom : catalog.effectiveOn;
  const announced = day < effectiveFrom;
  const idPrefix = `nhsa-${catalog.year}-${catalog.type}`;
  const id = /^\d+$/u.test(number) && (section === "negotiated-western" || section === "commercial")
    ? `${idPrefix}-${number}`
    : `${idPrefix}-${createHash("sha256").update(JSON.stringify(row.slice(0, 6))).digest("hex").slice(0, 16)}`;
  const period = agreementFrom && agreementThrough ? `条目有效期 ${agreementFrom} 至 ${agreementThrough}` : null;
  const catalogName = basic ? "国家基本医保药品目录" : "商业健康保险创新药品目录";
  const description = [sectionNames[section], `目录编号 ${number}`, coverage && `${coverage}类`, form,
    brand && `商品名 ${brand}`, code && `${code} ${classification ?? ""}`.trim(),
    announced ? "已公布，待生效" : "已生效", period].filter(Boolean).join(" · ");
  const eligibility = basic
    ? "该记录为药品目录条目。具体支付条件以正式目录和适用政策为准。"
    : "该记录为商保目录条目。具体保障以商业保险合同为准。";
  return {
    id, articleId: null, title: `${name} · ${catalog.year} 年${catalogName}`,
    kind: /** @type {const} */ ("reimbursement"), eventLabel: "目录药品条目",
    coverageScope: /** @type {const} */ ("product"), source: agency, agency, region: "中国",
    url: `${catalog.url}#page=${page}`, date: effectiveFrom, dateKind: /** @type {const} */ ("effective"),
    detail: `${description}。${eligibility}`, quote: scope || null,
    coverageType: catalog.type, catalogYear: catalog.year, catalogSection: section,
    catalogItem: number, catalogName: name, catalogPage: page, catalogNoticeUrl: catalog.noticeUrl,
    coverageClass: coverage || null, dosageForm: form || null, classificationCode: code || null,
    classification: classification || null, brand: brand || null, paymentStandard: payment || null,
    publishedOn: catalog.publishedOn, effectiveFrom, agreementFrom: agreementFrom || null, agreementThrough: agreementThrough || null,
    status: announced ? /** @type {const} */ ("announced") : /** @type {const} */ ("effective"),
  };
}

/**
 * Look for an exact drug name in the pinned national catalogs. Returned records describe
 * a drug and do not establish eligibility of the profile's indication or any patient.
 * @param {ProductQuery} profile @param {{now?: Date}} [options]
 * @returns {{ status: "available" | "unavailable" | "unsupported", facts: ReturnType<typeof buildFact>[] }}
 */
export function lookupProductReimbursement(profile, { now = new Date() } = {}) {
  const terms = [profile.product, ...(profile.productTerms ?? [])].map(key).filter(Boolean);
  if (!terms.length) return { status: "unsupported", facts: [] };
  const names = new Set(terms.flatMap((term) => synonyms.get(term) ?? [term]));
  return lookupCatalogFacts(now, ({ byName }) => [...new Set([...names].flatMap((name) => byName.get(name) ?? []))]);
}

/**
 * Restrict both the initial lookup and within-zone refinements to the current title.
 * @param {ReturnType<import("./evidenceZoneCatalogScope.mjs").evidenceZoneCatalogScope>} scope
 * @param {string} query @param {Date} now @param {number} page
 */
export function lookupZoneReimbursement(scope, query, now, page = 1) {
  const term = key(query);
  const names = synonyms.get(term) ?? [term];
  const result = lookupCatalogFacts(now, ({ catalog }) => catalog.entries.filter(row => {
    const [, , name, , , , paymentScope, , classification, brand] = row;
    return scope.matches({ name, brand, scope: paymentScope, classification }) && (!term
      || rowNames(row).some(rowName => names.some(candidate => rowName.includes(candidate)))
      || [paymentScope, classification].some(value => typeof value === "string" && key(value).includes(term)));
  }));
  const limit = 30;
  const total = result.facts.length;
  const currentPage = Math.min(page, Math.max(1, Math.ceil(total / limit)));
  const start = (currentPage - 1) * limit;
  return { ...result, total, page: currentPage, limit, facts: result.facts.slice(start, start + limit) };
}

/**
 * @param {Date} now
 * @param {(entry: {catalog: Catalog, byName: Map<string, CatalogRow[]>}) => CatalogRow[]} select
 * @returns {{status: "available" | "unavailable" | "unsupported", facts: ReturnType<typeof buildFact>[]}}
 */
function lookupCatalogFacts(now, select) {
  const indexed = catalogIndex();
  if (!indexed) return { status: "unavailable", facts: [] };

  const today = frontierDayIn(now);
  const released = indexed.filter(({ catalog }) => catalog.publishedOn <= today);
  if (!released.length) return { status: "unsupported", facts: [] };
  const current = new Map(released.filter(({ catalog }) => catalog.effectiveOn <= today)
    .map(({ catalog }) => [catalog.type, catalog.year]));
  const selected = released.filter(({ catalog }) => catalog.effectiveOn > today || current.get(catalog.type) === catalog.year);
  return {
    status: "available",
    facts: selected.flatMap(entry => select(entry).filter(row => !row[11] || row[11] >= today)
      .map(row => buildFact(entry.catalog, row, today))),
  };
}
