import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

/**
 * @typedef {"basic" | "commercial"} CatalogType
 * @typedef {"added" | "removed" | "changed"} ChangeKind
 * @typedef {[section: string, number: string, name: string, page: number, coverage?: string, form?: string,
 *   scope?: string, code?: string, classification?: string, brand?: string, from?: string, through?: string, payment?: string]} Row
 * @typedef {{year: number, publishedOn: string, effectiveOn: string, noticeUrl: string, url: string}} Version
 * @typedef {Version & { type: CatalogType, entries: Row[] }} Catalog
 * @typedef {{section: string, number: string, name: string, form: string | null, coverage: string | null,
 *   scope: string | null, code: string | null, classification: string | null, brand: string | null,
 *   agreementFrom: string | null, agreementThrough: string | null, payment: string | null, page: number, url: string}} CatalogEntry
 * @typedef {{id: string, kind: ChangeKind, name: string, form: string | null, fields: string[],
 *   before: CatalogEntry | null, after: CatalogEntry | null}} Change
 * @typedef {{type?: string | null, from?: string | number | null, to?: string | number | null, q?: string | null,
 *   change?: string | null, page?: string | number | null, limit?: string | number | null}} Params
 */

const fields = ["name", "form", "section", "coverage", "scope", "payment", "agreementFrom", "agreementThrough", "brand"];

/** @type {Catalog[] | null | undefined} */
let catalogs;
function readCatalogs() {
  if (catalogs !== undefined) return catalogs;
  try {
    const data = /** @type {{catalogs: Catalog[]}} */ (
      JSON.parse(readFileSync(new URL("./evidenceZoneReimbursementCatalog.json", import.meta.url), "utf8"))
    );
    catalogs = Array.isArray(data.catalogs) && data.catalogs.every(catalog => Array.isArray(catalog.entries)) ? data.catalogs : null;
  } catch {
    catalogs = null;
  }
  return catalogs;
}

/** @param {Version} value */
function version({ year, publishedOn, effectiveOn, noticeUrl, url }) {
  return { year, publishedOn, effectiveOn, noticeUrl, url };
}

const dosageName = /(?:液|丸|片|散|膏|颗粒|胶囊|剂)(?:\((?:[^()]+)\)|[ivx]+)?$/iu;

/** @param {Catalog} catalog @param {Row} row @returns {CatalogEntry[]} */
function entries(catalog, [section, number, printed, page, coverage, form, scope, code, classification, brand, from, through, payment]) {
  const lines = printed.split("\n");
  const names = section !== "herbal" && lines.every(line => line.length >= 5 && dosageName.test(line.normalize("NFKC")))
    ? lines : [lines.join("")];
  return names.map(name => ({ section, number, name,
    form: form || null, coverage: coverage || null, scope: scope || null, code: code || null,
    classification: classification || null, brand: brand || null, agreementFrom: from || null, agreementThrough: through || null,
    payment: payment || null, page, url: `${catalog.url}#page=${page}` }));
}

/** @param {string | null | undefined} value */
function key(value) {
  return (value ?? "").normalize("NFKC").toLowerCase().replace(/\s+/gu, "");
}

/** @param {CatalogEntry} row */
function family(row) {
  return row.section.endsWith("western") ? "western" : row.section.endsWith("traditional") ? "traditional" : row.section;
}

/** @param {string} name */
function nameKey(name) {
  return key(name).replace(/\(又称:/gu, "(").replace(/\(([ivx]{1,5})\)$/u, "$1");
}

const formGroups = [
  ["口服常释剂型", /(?:普通片剂|包衣片|肠溶片|薄膜衣片|片剂|片|肠溶胶囊|胶囊)$/u],
  ["缓释控释剂型", /(?:缓释片|缓释胶囊|控释片|控释胶囊)$/u],
  ["注射剂", /(?:注射用浓溶液|注射液|注射剂)$/u],
  ["口服液体剂", /(?:口服混悬液|口服溶液|口服液|糖浆剂|糖浆)$/u],
  ["颗粒剂", /(?:肠溶颗粒|颗粒剂|颗粒)$/u],
  ["软膏剂", /(?:软膏剂|软膏|乳膏)$/u],
];

/** @param {CatalogEntry} row */
function westernFormKey(row) {
  const name = nameKey(row.name);
  const explicit = key(row.form);
  if (explicit) return `${name}/${explicit}`;
  if (name.startsWith("注射用")) return `${name.slice(3)}/注射剂`;
  // A specific sustained-release form must match before the ordinary 片/胶囊 suffix.
  const match = [formGroups[1], formGroups[0], ...formGroups.slice(2)]
    .find(([, pattern]) => /** @type {RegExp} */ (pattern).test(name));
  if (!match) return null;
  const [form, suffix] = match;
  const base = name.replace(/** @type {RegExp} */ (suffix), "");
  return base.length >= 2 ? `${base}/${form}` : null;
}

/** @param {CatalogEntry} row */
function aliases(row) {
  const name = nameKey(row.name);
  if (family(row) === "herbal" || family(row) === "cold-otc" || family(row) === "traditional") {
    const match = /^(.*)\(([^()]+)\)$/u.exec(name);
    if (!match) return [name];
    const terms = match[2].split(/[、,]/u).filter(value => value.length >= 2 && !/^(?:不含|不包括|口服|胶囊|颗粒)/u.test(value));
    return [name, match[1], ...terms];
  }
  const form = westernFormKey(row);
  const match = /^(.*)\(([^()]+)\)$/u.exec(name);
  const recordedAliases = match ? [match[1], match[2]].filter(value => value.endsWith("片") && value.length >= 4) : [];
  // The national directory dropped the parenthetical manufacturing synonym for this
  // injection. Do not strip an arbitrary parenthesis that could be part of a formulation.
  if (name === "人高血糖素(生物合成高血糖素)" && key(row.form) === "注射剂") recordedAliases.push("人高血糖素");
  return [name, ...recordedAliases, ...(form ? [form] : [])];
}

/** @param {CatalogEntry} row */
function exact(row) {
  return `${family(row)}/${nameKey(row.name)}/${key(row.form)}`;
}

/** @param {CatalogEntry} left @param {CatalogEntry} right */
function equivalent(left, right) {
  if (family(left) !== family(right) || key(left.form) && key(right.form) && key(left.form) !== key(right.form)) return false;
  const first = nameKey(left.name);
  const second = nameKey(right.name);
  const firstForm = westernFormKey(left);
  const secondForm = westernFormKey(right);
  if (family(left) === "western" && firstForm && firstForm === secondForm) return true;
  if (family(left) === "commercial" && nameKey(left.name) !== nameKey(right.name)) return false;
  if (family(left) === "western" && key(left.form) !== key(right.form)) return false;
  const names = aliases(right);
  return aliases(left).some(name => names.includes(name))
    || left.name.split(" ").some(part => part.length >= 5 && nameKey(part) === second)
    || right.name.split(" ").some(part => part.length >= 5 && nameKey(part) === first);
}

/** @param {ChangeKind} kind @param {CatalogEntry | null} before @param {CatalogEntry | null} after @param {string[]} differences @returns {Change} */
function changeRow(kind, before, after, differences = []) {
  const row = /** @type {CatalogEntry} */ (after ?? before);
  const id = createHash("sha256").update(JSON.stringify([kind, before?.url, before?.number, before?.name, before?.form,
    after?.url, after?.number, after?.name, after?.form])).digest("hex").slice(0, 20);
  return { id, kind, name: row.name, form: row.form, fields: differences, before, after };
}

/** @type {Map<string, Change[]>} */
const cache = new Map();

/** @param {Catalog} from @param {Catalog} to */
function comparison(from, to) {
  const comparisonKey = `${from.type}/${from.year}/${to.year}`;
  const saved = cache.get(comparisonKey);
  if (saved) return saved;
  const prev = from.entries.flatMap(row => entries(from, row));
  const next = to.entries.flatMap(row => entries(to, row));
  /** @type {Map<string, CatalogEntry[]>} */
  const nextByName = new Map();
  for (const row of next) {
    const id = exact(row);
    const group = nextByName.get(id) ?? [];
    group.push(row);
    nextByName.set(id, group);
  }
  /** @type {Set<CatalogEntry>} */
  const used = new Set();
  /** @type {Array<[CatalogEntry, CatalogEntry | undefined]>} */
  const pairs = prev.map(left => {
    const right = nextByName.get(exact(left))?.shift();
    if (right) used.add(right);
    return [left, right];
  });
  const pending = next.filter(right => !used.has(right));
  const archived = pairs.filter(([, right]) => !right).map(([left]) => left);
  /** @type {Change[]} */
  const results = [];
  for (const [left, exactRight] of pairs) {
    const options = exactRight ? [] : pending.filter(right => !used.has(right) && equivalent(left, right));
    const only = options.length === 1 ? options[0] : undefined;
    // A named herbal synonym can merge into an existing name in the new catalogue.
    const herbalMerge = !only && !exactRight && family(left) === "herbal" && next.find(right => equivalent(left, right));
    const right = exactRight ?? only ?? (herbalMerge || undefined);
    if (!right) {
      results.push(changeRow("removed", left, null));
      continue;
    }
    used.add(right);
    const modified = fields.filter(field => key(left[/** @type {keyof CatalogEntry} */ (field)]?.toString())
      !== key(right[/** @type {keyof CatalogEntry} */ (field)]?.toString()));
    if (modified.length) results.push(changeRow("changed", left, right, modified));
  }
  for (const right of pending) {
    if (used.has(right)) continue;
    // Where an official row split two forms, retain the matched form and surface the
    // independently listed form as an addition; do not silently discard ambiguous rows.
    const markers = archived.filter(left => equivalent(left, right));
    if (family(right) === "herbal" && markers.length === 1) {
      results.push(changeRow("changed", markers[0], right, ["name", "scope"]));
    } else results.push(changeRow("added", null, right));
  }
  const order = { added: 0, changed: 1, removed: 2 };
  results.sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name, "zh-CN") || a.id.localeCompare(b.id));
  cache.set(comparisonKey, results);
  return results;
}

/** @param {string | number | null | undefined} value @param {number} fallback @param {number} maximum */
function integer(value, fallback, maximum) {
  if (value === null || value === undefined || String(value).trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? Math.min(parsed, maximum) : fallback;
}

/** Compare two pinned national catalogue versions without network calls.
 * @param {Params} [params] @param {ReturnType<import("./evidenceZoneCatalogScope.mjs").evidenceZoneCatalogScope>} [scope] */
export function readEvidenceZoneCatalogChanges(params = {}, scope) {
  const type = params.type === "commercial" ? "commercial" : "basic";
  const change = ["added", "removed", "changed"].includes(params.change ?? "") ? params.change : "all";
  const q = (params.q ?? "").trim().slice(0, 120);
  const limit = integer(params.limit, 20, 50);
  const page = integer(params.page, 1, 10000);
  const imported = readCatalogs();
  const matching = (imported ?? []).filter(row => row.type === type).sort((a, b) => a.year - b.year);
  const previous = matching.at(-2);
  const latest = matching.at(-1);
  const from = matching.find(row => row.year === integer(params.from, previous?.year ?? 0, 9999));
  const to = matching.find(row => row.year === integer(params.to, latest?.year ?? 0, 9999));
  const base = { type, change, q, page, limit, scopeTitle: scope?.title ?? null,
    from: from ? version(from) : null, to: to ? version(to) : null, versions: matching.map(version) };
  const counts = { added: 0, removed: 0, changed: 0 };
  if (!imported || !from || !to || from.year >= to.year) {
    return { ...base, status: imported ? "unsupported" : "unavailable", counts, total: 0, changes: /** @type {Change[]} */ ([]) };
  }
  const results = comparison(from, to);
  const query = key(q);
  const relevant = results.filter(row => (!scope || [row.before, row.after].some(entry => entry && scope.matches(entry)))
    && (!query || [row.name, row.form, row.before?.name, row.after?.name, row.before?.brand, row.after?.brand,
      row.before?.scope, row.after?.scope].some(value => key(value).includes(query))));
  for (const row of relevant) counts[row.kind] += 1;
  const filtered = change === "all" ? relevant : relevant.filter(row => row.kind === change);
  return { ...base, status: "ready", counts, total: filtered.length,
    changes: filtered.slice((page - 1) * limit, page * limit) };
}
