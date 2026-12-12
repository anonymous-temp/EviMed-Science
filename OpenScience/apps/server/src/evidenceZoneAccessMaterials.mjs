import { lookupZoneReimbursement } from "./evidenceZoneReimbursementCatalog.mjs";

/**
 * Official directory entries and their conditions are returned for this topic.
 * @param {ReturnType<import("./evidenceZoneCatalogScope.mjs").evidenceZoneCatalogScope>} scope
 * @param {string} query @param {Date} now @param {number} page
 */
export function readEvidenceZoneAccessMaterials(scope, query, now, page = 1) {
  return { scopeTitle: scope.title, directory: lookupZoneReimbursement(scope, query, now, page) };
}
