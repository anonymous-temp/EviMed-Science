/** @param {unknown} value */
function fold(value) {
  return typeof value === "string" ? value.normalize("NFKC").toLowerCase().replace(/[‐‑‒–—―−]/gu, "-") : "";
}

/** @param {string} value @param {string} term */
export function containsZoneTerm(value, term) {
  const needle = fold(term).trim();
  if (needle.length < 2) return false;
  const content = fold(value);
  if (/\p{Script=Han}/u.test(needle)) {
    const compact = (/** @type {string} */ text) => text.replace(/[\s、，·]/gu, "");
    return compact(content).includes(compact(needle));
  }
  const literal = needle.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&").replace(/\s+/gu, "\\s*");
  return new RegExp(`(?:^|[^a-z0-9])${literal}(?:$|[^a-z0-9])`, "u").test(content);
}

/**
 * A directory row must cover each clinical concept named by the zone. Policy-process
 * terms describe why a zone exists and do not narrow the official drug rows.
 * @param {string} title @param {readonly (readonly string[])[]} groups
 */
export function evidenceZoneCatalogScope(title, groups) {
  const titleKey = fold(title);
  const clinical = groups.flatMap(([label, ...aliases]) => {
    const labelKey = fold(label);
    if (!labelKey || /^(?:医保|医疗保障|集采|国家医保|商保|药品价格|报销|reimbursement|marketaccess)/u.test(labelKey)) return [];
    const subject = labelKey.replace(/(?:药物|用药|治疗药品|药品)$/u, "");
    if (![subject, ...aliases].some(term => containsZoneTerm(title, term))) return [];
    return [[...new Set([subject, labelKey, ...aliases.map(fold)].filter(term => term.length >= 2))]];
  });
  const titleTerms = clinical.length ? clinical : titleKey.length >= 2 ? [[titleKey]] : [];
  return {
    title,
    /** @param {{name?: string | null, brand?: string | null, scope?: string | null, classification?: string | null}} row */
    matches(row) {
      const fields = [row.name, row.brand, row.scope, row.classification].filter(value => typeof value === "string" && value.length);
      if (!titleTerms.length || !fields.length) return false;
      if (titleTerms.every(terms => terms.some(term => fields.some(field => containsZoneTerm(field, term))))) return true;
      // National reimbursement entries often omit the disease in `scope` for unrestricted drugs;
      // allow a match when the drug name/brand directly hits a zone concept and `scope` does not contradict it.
      const nameFields = [row.name, row.brand].filter(value => typeof value === "string" && value.length);
      if (titleTerms.length > 1 && nameFields.length > 0 && titleTerms.some(terms => terms.some(term => nameFields.some(field => containsZoneTerm(field, term))))) {
        return !row.scope || titleTerms.some(terms => terms.some(term => containsZoneTerm(row.scope, term)));
      }
      return false;
    },
  };
}
