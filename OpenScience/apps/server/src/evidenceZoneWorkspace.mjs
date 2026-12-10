import { HttpError } from "./security.mjs";
import { readEvidenceZoneAccessMaterials } from "./evidenceZoneAccessMaterials.mjs";
import { readEvidenceZoneCatalogChanges } from "./evidenceZoneCatalogChanges.mjs";
import { evidenceZoneCatalogScope } from "./evidenceZoneCatalogScope.mjs";
import { validateEvidenceZonePackageSelection } from "./evidenceZonePackages.mjs";

/** Compose existing authorized zone reads with bounded registry reads and immutable packages.
 * @param {{reads:any,trials:any,packages:any,draftPackage?:(user:any,material:any,selection:{itemIds:string[],cardIds:string[]},field:"purpose"|"scope")=>Promise<string>,now?:()=>Date}} options */
export function createEvidenceZoneWorkspace({ reads, trials, packages, draftPackage, now = () => new Date() }) {
  /** @param {any} user @param {string} id */
  async function authorize(user, id) {
    const detail = await reads.detail(user, id);
    if (!detail?.zone) throw new HttpError(404, "evidence_zone_not_found", "The zone is not available.");
    return detail.zone;
  }
  /** The same bounded, reader-visible selection feeds the picker and package validation.
   * @param {any} user @param {string} id */
  async function materials(user, id) {
    const zone = await authorize(user, id);
    const dataCutoff = now().toISOString();
    const items = [];
    const seen = new Set();
    let cursor = null;
    let itemTotal = null;
    let itemHasMore = false;
    // Four pages suffice for the current 30-row source API. The cap also bounds a faulty repeated cursor.
    for (let page = 0; page < 4; page += 1) {
      const params = new URLSearchParams({ window: "all" });
      if (cursor) params.set("cursor", cursor);
      const result = await reads.items(user, id, params);
      if (page === 0) itemTotal = Number.isSafeInteger(result.total) ? result.total : null;
      const rows = Array.isArray(result.items) ? result.items : [];
      for (const row of rows) if (row?.id && !seen.has(row.id)) { seen.add(row.id); items.push(row); }
      itemHasMore = Boolean(result.nextCursor) || items.length > 100;
      if (!result.nextCursor || items.length >= 100 || result.nextCursor === cursor) break;
      cursor = result.nextCursor;
    }
    const supplier = await reads.cards(user, id);
    return { zone, items: items.slice(0, 100), cards: supplier.cards ?? [], coverage: {
      dataCutoff, window: "currently-collected", itemLimit: 100, itemTotal, itemHasMore,
      cardLimit: 50, cardHasMore: null,
    } };
  }
  function requirePackages() {
    if (!packages) throw new HttpError(503, "evidence_packages_unavailable", "Package storage is not available.");
    return packages;
  }
  return {
    materials,
    /** @param {any} user @param {string} id @param {URLSearchParams} params */
    async analyze(user, id, params) {
      const feature = params.get("function");
      if (feature === "product") {
        if (!params.has("product") && !params.has("indication")) return reads.products(user, id);
        const product = params.get("product")?.normalize("NFKC").trim() ?? "";
        const indication = params.get("indication")?.normalize("NFKC").trim() ?? "";
        if (!product || !indication || product.length > 120 || indication.length > 320 || /[\p{Cc}\p{Cf}]/u.test(product + indication)) {
          throw new HttpError(400, "evidence_query_invalid", "Provide a drug name and indication.");
        }
        return reads.products(user, id, { product, indication });
      }
      if (feature === "access" || feature === "directory") {
        const catalogQuery = params.get("q")?.normalize("NFKC").trim() ?? "";
        if (catalogQuery.length > 120) throw new HttpError(400, "evidence_query_invalid", "The catalog query is too long.");
        const zone = await authorize(user, id);
        const groups = await reads.workspaceKeywordGroups(user, zone.id);
        const scope = evidenceZoneCatalogScope(zone.title, groups);
        if (feature === "access") {
          const page = Number(params.get("page") ?? 1);
          if (!Number.isSafeInteger(page) || page < 1) throw new HttpError(400, "evidence_query_invalid", "Invalid catalog page.");
          return readEvidenceZoneAccessMaterials(scope, catalogQuery, now(), page);
        }
        return readEvidenceZoneCatalogChanges({ ...Object.fromEntries(params), q: catalogQuery }, scope);
      }
      if (feature !== "pipeline" && feature !== "comparison") throw new HttpError(400, "evidence_query_invalid", "Invalid workspace function.");
      const query = params.get("q")?.trim() ?? null;
      if (query && query.length > 200) throw new HttpError(400, "evidence_query_invalid", "The query is too long.");
      const zone = await authorize(user, id);
      const keywordGroups = await reads.workspaceKeywordGroups(user, zone.id);
      return trials.analyze({ zone, keywordGroups, query }, { includeOutcomeValues: feature === "comparison" });
    },
    /** @param {any} user @param {string} id */
    async listPackages(user, id) { await authorize(user, id); return requirePackages().list(user, id); },
    /** @param {any} user @param {string} id @param {any} selection */
    async createPackage(user, id, selection) { const store = requirePackages(); return store.create(user, await materials(user, id), selection); },
    /** @param {any} user @param {string} id @param {unknown} selection */
    async draftPackageField(user, id, selection) {
      if (!selection || typeof selection !== "object" || Array.isArray(selection)
        || Object.keys(selection).some(key => key !== "itemIds" && key !== "cardIds" && key !== "field")) {
        throw new HttpError(400, "evidence_package_invalid", "A package field and explicit material selection are required.");
      }
      const input = /** @type {Record<string, any>} */ (selection);
      if (input.field !== "purpose" && input.field !== "scope")
        throw new HttpError(400, "evidence_package_invalid", "A valid package field is required.");
      if (!Array.isArray(input.itemIds) || !Array.isArray(input.cardIds))
        throw new HttpError(400, "evidence_package_invalid", "An explicit material selection is required.");
      if (!draftPackage) throw new HttpError(503, "evidence_package_draft_unavailable", "Package drafting is not available.");
      const material = input.itemIds.length || input.cardIds.length
        ? await materials(user, id)
        : { zone: await authorize(user, id), items: [], cards: [] };
      const { itemIds, cardIds, itemMap, cardMap } = validateEvidenceZonePackageSelection(user, material, selection, { allowEmpty: true });
      const selectedMaterial = { ...material, items: itemIds.map(key => itemMap.get(key)), cards: cardIds.map(key => cardMap.get(key)) };
      const value = await draftPackage(user, selectedMaterial, { itemIds, cardIds }, input.field);
      await authorize(user, id);
      return { value };
    },
    /** @param {any} user @param {string} id @param {string} packageId */
    async readPackage(user, id, packageId) { await authorize(user, id); return requirePackages().read(user, id, packageId); },
  };
}
